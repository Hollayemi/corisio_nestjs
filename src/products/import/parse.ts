import { BadRequestException } from "@nestjs/common";
import Papa from "papaparse";
import { readSheet } from "read-excel-file/node";

export const MAX_IMPORT_ROWS = 2000;

export const IMPORT_COLUMNS = [
  "name", "category", "subcategory", "price", "stock", "unit",
  "sku", "description", "reorder_level", "weight", "tags", "image_url",
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];

/** Headings people actually type, mapped to ours. */
const ALIASES: Record<string, ImportColumn> = {
  productname: "name", product: "name",
  subcategory: "subcategory",
  unitprice: "price", sellingprice: "price",
  quantity: "stock", qty: "stock",
  unittype: "unit",
  reorderlevel: "reorder_level", lowstocklevel: "reorder_level",
  image: "image_url", imageurl: "image_url", picture: "image_url",
};

function columnFor(heading: string): ImportColumn | null {
  const key = heading.toLowerCase().replace(/[^a-z]/g, "");
  return ALIASES[key] ?? IMPORT_COLUMNS.find((c) => c.replace(/_/g, "") === key) ?? null;
}

/** `line` is the row number as the spreadsheet shows it (the headings are row 1). */
export type ImportRow = { line: number; values: Partial<Record<ImportColumn, string>> };

export async function parseImportFile(buffer: Buffer, filename: string): Promise<ImportRow[]> {
  const name = filename.toLowerCase();
  let table: unknown[][];
  if (name.endsWith(".csv")) {
    // Excel writes a byte-order mark, which would otherwise become part of the first heading
    table = Papa.parse<string[]>(buffer.toString("utf8").replace(/^\uFEFF/, "")).data;
  } else if (name.endsWith(".xlsx")) {
    try {
      table = await readSheet(buffer);
    } catch {
      throw new BadRequestException("That file couldn't be read as an Excel (.xlsx) workbook");
    }
  } else {
    throw new BadRequestException("Upload a .csv or .xlsx file");
  }

  const [headings, ...body] = table;
  const columns = (headings ?? []).map((h) => columnFor(String(h ?? "")));
  if (!columns.includes("name") && !columns.includes("sku")) {
    throw new BadRequestException('The first row must be headings, including "name" (or "sku" to update)');
  }

  const rows: ImportRow[] = [];
  body.forEach((cells, i) => {
    const values: ImportRow["values"] = {};
    columns.forEach((column, j) => {
      const text = String(cells[j] ?? "").trim();
      if (column && text) values[column] = text;
    });
    if (Object.keys(values).length) rows.push({ line: i + 2, values });
  });

  if (!rows.length) throw new BadRequestException("The file has no products");
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new BadRequestException(`Import at most ${MAX_IMPORT_ROWS} products at a time`);
  }
  return rows;
}

/** "₦1,500.50" and "NGN 1500" are both fine; anything else that isn't a number is NaN. */
export function parseAmount(text: string): number {
  const cleaned = text.replace(/₦|ngn|,|\s/gi, "");
  return /^\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : NaN;
}
