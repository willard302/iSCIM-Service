import { randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import nodemailer, { type Transporter } from "nodemailer";
import { getStorageDirectory } from "../config/numberCharts.js";
import { HttpError } from "../utils/httpError.js";

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}

const getSmtpConfig = (): SmtpConfig | null => {
  const host = process.env.SMTP_HOST?.trim() ?? "";
  const from = process.env.MAIL_FROM?.trim() ?? "";
  if (!host || !from) return null;

  const port = Number(process.env.SMTP_PORT) || 587;
  const secure = process.env.SMTP_SECURE?.trim();
  return {
    host,
    port,
    // 465 為 SMTPS（連線即 TLS）；587 以 STARTTLS 升級。可用 SMTP_SECURE 覆寫
    secure: secure ? secure === "true" : port === 465,
    user: process.env.SMTP_USER ?? "",
    pass: process.env.SMTP_PASS ?? "",
    from,
  };
};

let transporter: { key: string; instance: Transporter } | null = null;

const getTransporter = (config: SmtpConfig) => {
  const key = JSON.stringify(config);
  if (transporter?.key !== key) {
    transporter = {
      key,
      instance: nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        ...(config.user ? { auth: { user: config.user, pass: config.pass } } : {}),
      }),
    };
  }
  return transporter.instance;
};

/** 本機與測試用寄件匣：`MAIL_OUTBOX=file` 時信件寫成 JSON 檔，不實際寄出 */
const isOutboxEnabled = () => process.env.MAIL_OUTBOX === "file";

export const getMailOutboxDirectory = () => process.env.MAIL_OUTBOX_DIR || join(getStorageDirectory(), "mail-outbox");

let outboxSequence = 0;

const writeToOutbox = async (mail: OutgoingMail) => {
  const directory = getMailOutboxDirectory();
  await mkdir(directory, { recursive: true });

  // 檔名依時間與序號排序即為寄送順序（同一毫秒內寄出多封時以序號區分）
  outboxSequence += 1;
  const fileName = `${Date.now()}-${String(outboxSequence).padStart(6, "0")}-${randomUUID()}.json`;
  // 先寫入暫存檔再改名：讀取寄件匣的一方（例如契約測試）不會讀到寫到一半的檔案
  const temporaryPath = join(directory, `${fileName}.tmp`);
  await writeFile(temporaryPath, `${JSON.stringify({ ...mail, sentAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
  await rename(temporaryPath, join(directory, fileName));
};

export const mailService = {
  /** 是否能寄信；不能寄時 API 應直接回錯誤，而不是讓使用者以為信已寄出 */
  isAvailable(): boolean {
    return Boolean(getSmtpConfig()) || isOutboxEnabled();
  },

  async send(mail: OutgoingMail): Promise<void> {
    const config = getSmtpConfig();

    if (config) {
      try {
        await getTransporter(config).sendMail({ from: config.from, ...mail });
      } catch (error) {
        throw new Error(`mailService.send failed: ${String(error)}`, { cause: error });
      }
      return;
    }

    if (isOutboxEnabled()) {
      await writeToOutbox(mail);
      return;
    }

    throw new HttpError(503, "Email delivery is not configured.");
  },
};
