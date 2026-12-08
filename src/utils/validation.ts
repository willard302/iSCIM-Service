export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 8～20 字元，至少包含一個大寫字母、一個小寫字母與一個數字 */
export const PASSWORD_PATTERN = /^(?=.*[0-9])(?=.*[a-z])(?=.*[A-Z]).{8,20}$/;

export const PASSWORD_RULE_MESSAGE = "Password must be 8-20 characters and include uppercase, lowercase, and a number.";

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const isValidIsoDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

/** 從 JSON body 取出字串欄位；不是字串時回傳 undefined */
export const readString = (body: unknown, key: string): string | undefined => {
  if (!body || typeof body !== "object") return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
};
