export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const digits = input.replace(/\D+/g, "");
  return digits.length ? digits : null;
}

/** "08012345678", "8147702684" or "+234 801 234 5678" → "2348012345678". Local numbers are read as Nigerian. */
export function toE164Digits(input: string | null | undefined): string | null {
  let digits = normalizePhone(input);
  if (!digits) return null;

  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (digits.startsWith("0")) {
    digits = "234" + digits.slice(1);
  } else if (digits.length === 10) {
    digits = "234" + digits;
  }

  return digits.length >= 10 && digits.length <= 15 ? digits : null;
}