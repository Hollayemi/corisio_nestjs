import { BadGatewayException, BadRequestException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DatabaseService } from "../database/database.service.js";
import type { RouteRequestDto } from "./maps.dto.js";

export type Route = { distanceMeters: number; durationSeconds: number; polyline: string };

const ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";
const CACHE_MS = 5 * 60_000;
const CACHE_SIZE = 500;

/**
 * Every Google route costs money, so the key stays on the server and each call is
 * counted: the same trip (to about 100 m) is answered from memory for a few minutes,
 * and there is a daily limit per person and for the whole platform.
 */
@Injectable()
export class MapsService {
  private readonly logger = new Logger(MapsService.name);
  private readonly cache = new Map<string, { at: number; route: Route }>();

  constructor(private readonly db: DatabaseService, private readonly config: ConfigService) {}

  async route(userId: string, dto: RouteRequestDto): Promise<Route> {
    const key = this.config.get<string>("GOOGLE_MAPS_SERVER_KEY");
    if (!key) throw new ServiceUnavailableException("Routes aren't set up yet");

    const { origin, destination: to } = dto;
    const hasPoint = to.lat != null && to.lng != null;
    if (!hasPoint && !to.address) throw new BadRequestException("Where to?");

    const near = (n: number) => n.toFixed(3);
    const cacheKey = `${near(origin.lat)},${near(origin.lng)}>${hasPoint ? `${near(to.lat!)},${near(to.lng!)}` : to.address!.toLowerCase()}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.route;

    await this.spend(`user:${userId}`, this.limit("MAPS_ROUTE_USER_DAILY_LIMIT", 50), "You've used today's route requests. Open Google Maps instead.");
    await this.spend("all", this.limit("MAPS_ROUTE_DAILY_LIMIT", 1000), "Routes are busy today. Open Google Maps instead.");

    const point = (lat: number, lng: number) => ({ location: { latLng: { latitude: lat, longitude: lng } } });
    let body: { routes?: { distanceMeters?: number; duration?: string; polyline?: { encodedPolyline?: string } }[] };
    try {
      const res = await fetch(ROUTES_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": key,
          "X-Goog-FieldMask": "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline",
        },
        body: JSON.stringify({
          origin: point(origin.lat, origin.lng),
          destination: hasPoint ? point(to.lat!, to.lng!) : { address: to.address },
          travelMode: "DRIVE",
          regionCode: "ng",
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        this.logger.error(`Google Routes ${res.status}: ${(await res.text()).slice(0, 300)}`);
        throw new BadGatewayException("Couldn't get a route right now");
      }
      body = await res.json();
    } catch (err) {
      if (err instanceof HttpException) throw err;
      this.logger.error(`Google Routes unreachable: ${(err as Error).message}`);
      throw new BadGatewayException("Couldn't get a route right now");
    }

    const found = body.routes?.[0];
    if (!found?.polyline?.encodedPolyline) throw new NotFoundException("No road route found");
    const route: Route = {
      distanceMeters: found.distanceMeters ?? 0,
      durationSeconds: parseInt(found.duration ?? "0", 10),
      polyline: found.polyline.encodedPolyline,
    };
    if (this.cache.size >= CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(cacheKey, { at: Date.now(), route });
    return route;
  }

  private limit(name: string, fallback: number) {
    const n = Number(this.config.get(name));
    return Number.isInteger(n) && n >= 0 && this.config.get(name) !== "" ? n : fallback;
  }

  /** Counts one call, atomically, unless today's limit is already used up. */
  private async spend(key: string, limit: number, message: string) {
    const day = new Date().toISOString().slice(0, 10);
    const rows = await this.db.$queryRaw<unknown[]>`
      INSERT INTO "MapsUsage" ("key", "day", "count")
      SELECT ${key}, ${day}, 1 WHERE ${limit}::int > 0
      ON CONFLICT ("key", "day") DO UPDATE SET "count" = "MapsUsage"."count" + 1
      WHERE "MapsUsage"."count" < ${limit}::int
      RETURNING "count"`;
    if (rows.length === 0) throw new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
  }
}
