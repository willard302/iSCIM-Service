import { HttpError } from "./httpError.js";

const REQUEST_TIMEOUT_MS = 10_000;

export interface OAuthFormResponse {
  status: number;
  ok: boolean;
  json: () => unknown;
}

/**
 * 以表單 POST 到 Google／Apple 的 token、revoke endpoint。逾時包含讀取回應內容的時間，
 * 超過時拋出 504，避免登入請求因對方沒有回應而長時間等待
 */
export const postOAuthForm = async (url: string, form: Record<string, string>, label: string): Promise<OAuthFormResponse> => {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    return { status: response.status, ok: response.ok, json: () => JSON.parse(text) };
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new HttpError(504, `${label} did not respond in time. Please try again.`);
    }
    throw error;
  }
};
