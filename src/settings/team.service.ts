import { ASSIGNABLE_STAFF_ROLES } from './settings.constants.js';
// src/admin-settings/team.service.ts
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { StoreMemberRole } from "../generated/prisma/enums.js";
import { EmailZohoAdapter } from "../notification/channels/email-zoho.adapter.js";
import { randomBytes } from "crypto";
import { InviteAdminUserDto } from "./dto/invite-admin.dto.js";
import { UpdateTeamStatusDto } from "./dto/update-team-status.dto.js";
import { serializeTeamMember } from "./settings.serializer.js";
import {
  ROLE_LABELS,
} from "./settings.constants.js";
import { DatabaseService } from "../database/database.service.js";

/** Only the owner may invite, suspend or remove a manager. */
function assertCanActOn(actor: StoreMemberRole, target: StoreMemberRole | null) {
  if (target === "OPERATIONS_MANAGER" && actor !== "OWNER") {
    throw new ForbiddenException("Only the store owner can manage operations managers");
  }
}

@Injectable()
export class TeamService {
  constructor(
    private db: DatabaseService,
    private email: EmailZohoAdapter,
  ) {}

  /** The raw token only ever leaves the server inside this email. */
  private async sendInvite(storeId: string, to: string, role: StoreMemberRole, token: string) {
    const store = await this.db.store.findUniqueOrThrow({ where: { id: storeId }, select: { name: true } });
    const base = (process.env.FRONTEND_URL ?? "http://localhost:4000").replace(/\/+$/, "");
    const sent = await this.email.send({
      to,
      subject: `Join ${store.name} on Corisio`,
      body: `You've been invited to join ${store.name} as ${ROLE_LABELS[role]}. The link expires in 7 days.`,
      url: `${base}/dashboard/auth/invite?token=${token}`,
    });
    if (!sent.ok) {
      throw new ServiceUnavailableException(
        "The invitation was saved, but the email didn't send. Use Resend to try again.",
      );
    }
  }

  // ────────────────────────────────────────────────────────────
  // List team for a store
  // ────────────────────────────────────────────────────────────

  async list(storeId: string, currentUserId: string) {
    const [members, invitations] = await Promise.all([
      this.db.storeMember.findMany({
        where: { storeId },
        include: {
          user: {
            select: {
              id: true,
              name: true,
              image: true,
              email: true,
              lastLoginAt: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.db.adminInvitation.findMany({
        where: {
          storeId,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: "desc" },
      }),
    ]);

    const items = [
      ...members.map((m) =>
        serializeTeamMember(
          {
            id: m.id,
            name: m.user.name,
            image: m.user.image,
            email: m.user.email,
            role: m.role,
            status: m.status,
            lastLoginAt: m.user.lastLoginAt,
          },
          { canManage: m.user.id !== currentUserId && m.role !== "OWNER" },
        ),
      ),
      ...invitations.map((inv) => ({
        id: `invite_${inv.id}`,
        fullName: inv.email.split("@")[0],
        avatar: null,
        email: inv.email,
        role: (inv.storeRole ?? "SUPPORT").toLowerCase(),
        roleLabel: inv.storeRole ? ROLE_LABELS[inv.storeRole] : "Support",
        lastActiveAt: null,
        status: "invited" as const,
        canManage: true,
      })),
    ];

    return { items };
  }

  // ────────────────────────────────────────────────────────────
  // Invite a staff member to a store
  // ────────────────────────────────────────────────────────────

  async invite(
    storeId: string,
    dto: InviteAdminUserDto,
    invitedById: string,
    actorRole: StoreMemberRole,
  ) {
    if (!ASSIGNABLE_STAFF_ROLES.includes(dto.role)) {
      throw new BadRequestException(
        "You cannot assign this role. Owners are set at store creation.",
      );
    }

    assertCanActOn(actorRole, dto.role);

    const email = dto.email.toLowerCase();

    // Already a member of this store?
    const existingUser = await this.db.user.findUnique({ where: { email } });
    if (existingUser) {
      const existingMember = await this.db.storeMember.findFirst({
        where: { userId: existingUser.id, storeId },
      });
      if (existingMember) {
        throw new ConflictException("This user is already a member of this store");
      }
    }

    // Pending invite already exists for this email + store?
    const existingInvite = await this.db.adminInvitation.findFirst({
      where: {
        email,
        storeId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (existingInvite) {
      throw new ConflictException("An invitation is already pending for this email");
    }

    const token = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const invitation = await this.db.adminInvitation.create({
      data: {
        email,
        token,
        storeId,                                 // ← tenant FK
        storeRole: dto.role,
        invitedById,
        expiresAt,
      },
    });

    await this.sendInvite(storeId, email, dto.role, token);

    return {
      id: `invite_${invitation.id}`,
      fullName: email.split("@")[0],
      avatar: null,
      email,
      role: dto.role.toLowerCase(),
      roleLabel: ROLE_LABELS[dto.role],
      lastActiveAt: null,
      status: "invited" as const,
      canManage: true,
    };
  }

  // ────────────────────────────────────────────────────────────
  // Resend invitation
  // ────────────────────────────────────────────────────────────

  async resend(storeId: string, invitationId: string, actorRole: StoreMemberRole) {
    // The list shows pending invitations as "invite_<id>"
    invitationId = invitationId.replace(/^invite_/, "");
    const invite = await this.db.adminInvitation.findFirst({
      where: { id: invitationId, storeId },       // ← tenant filter
    });
    if (!invite || invite.acceptedAt || invite.revokedAt) {
      throw new NotFoundException("Invitation not found");
    }
    assertCanActOn(actorRole, invite.storeRole);

    const token = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await this.db.adminInvitation.update({
      where: { id: invitationId },
      data: { token, expiresAt },
    });

    await this.sendInvite(storeId, invite.email, invite.storeRole!, token);

    return { id: `invite_${invitationId}` };
  }

  // ────────────────────────────────────────────────────────────
  // Update member status (activate / suspend)
  // ────────────────────────────────────────────────────────────

  async updateStatus(
    storeId: string,
    memberId: string,
    dto: UpdateTeamStatusDto,
    currentUserId: string,
    actorRole: StoreMemberRole,
  ) {
    const member = await this.db.storeMember.findFirst({
      where: { id: memberId, storeId },           // ← tenant filter
      include: { user: true },
    });
    if (!member) throw new NotFoundException("Team member not found");

    if (member.userId === currentUserId) {
      throw new BadRequestException("You cannot change your own status");
    }
    if (member.role === "OWNER") {
      throw new ForbiddenException("You cannot suspend the store owner");
    }
    assertCanActOn(actorRole, member.role);

    await this.db.storeMember.update({
      where: { id: memberId },
      data: {
        status: dto.status === "active" ? "ACTIVE" : "SUSPENDED",
      },
    });

    // Suspending a member should also kill their sessions so they can't
    // keep acting on this store. Sessions are platform-wide though, so
    // only revoke if this was their only active store membership.
    if (dto.status === "suspended") {
      const otherActive = await this.db.storeMember.count({
        where: {
          userId: member.userId,
          status: "ACTIVE",
          NOT: { id: memberId },
        },
      });
      if (otherActive === 0) {
        await this.db.adminSession.updateMany({
          where: { userId: member.userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
    }

    const refreshed = await this.db.storeMember.findUniqueOrThrow({
      where: { id: memberId },
      include: { user: true },
    });

    return serializeTeamMember(
      {
        id: refreshed.id,
        name: refreshed.user.name,
        image: refreshed.user.image,
        email: refreshed.user.email,
        role: refreshed.role,
        status: refreshed.status,
        lastLoginAt: refreshed.user.lastLoginAt,
      },
      { canManage: true },
    );
  }

  // ────────────────────────────────────────────────────────────
  // Remove member from store (does NOT delete the user)
  // ────────────────────────────────────────────────────────────

  async remove(storeId: string, memberId: string, currentUserId: string, actorRole: StoreMemberRole) {
    // Cancelling a pending invitation comes through the same button
    if (memberId.startsWith("invite_")) {
      const id = memberId.slice("invite_".length);
      const invite = await this.db.adminInvitation.findFirst({ where: { id, storeId, acceptedAt: null } });
      if (!invite) throw new NotFoundException("Invitation not found");
      assertCanActOn(actorRole, invite.storeRole);
      await this.db.adminInvitation.update({ where: { id }, data: { revokedAt: new Date() } });
      return { id: memberId };
    }

    const member = await this.db.storeMember.findFirst({
      where: { id: memberId, storeId },
    });
    if (!member) throw new NotFoundException("Team member not found");

    if (member.userId === currentUserId) {
      throw new BadRequestException("You cannot remove yourself");
    }
    if (member.role === "OWNER") {
      throw new ForbiddenException("You cannot remove the store owner");
    }
    assertCanActOn(actorRole, member.role);

    await this.db.storeMember.delete({ where: { id: memberId } });

    // If they no longer belong to any store, they're effectively a customer
    const remaining = await this.db.storeMember.count({
      where: { userId: member.userId },
    });
    if (remaining === 0) {
      // Optional: reset their platform role to CUSTOMER
      // await this.db.user.update({
      //   where: { id: member.userId },
      //   data: { role: "CUSTOMER" },
      // });
    }

    return { id: memberId };
  }
}