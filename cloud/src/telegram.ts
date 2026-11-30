// Minimal Telegram Bot API client. The token lives only in the Worker's secrets.

export interface TgUser {
  id: number;
  first_name?: string;
}
export interface TgChat {
  id: number;
  type: string;
}
export interface TgMessage {
  message_id: number;
  chat: TgChat;
  from?: TgUser;
  text?: string;
  date: number;
}
export interface TgCallback {
  id: string;
  from: TgUser;
  message?: TgMessage;
  data?: string;
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallback;
}

export type Button = { text: string; callback_data: string };
export type Keyboard = Button[][];

export class Telegram {
  constructor(
    private readonly token: string,
    private readonly base = "https://api.telegram.org",
  ) {}

  private async call(method: string, body: unknown): Promise<unknown> {
    const res = await fetch(`${this.base}/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: unknown };
    if (!json.ok) console.error(`telegram ${method} failed: ${res.status} ${json.description ?? ""}`);
    return json.result;
  }

  send(chatId: number, html: string, keyboard?: Keyboard): Promise<unknown> {
    return this.call("sendMessage", {
      chat_id: chatId,
      text: html,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard ? { inline_keyboard: keyboard } : undefined,
    });
  }

  answer(callbackId: string, text?: string): Promise<unknown> {
    return this.call("answerCallbackQuery", { callback_query_id: callbackId, text });
  }

  typing(chatId: number): Promise<unknown> {
    return this.call("sendChatAction", { chat_id: chatId, action: "typing" });
  }
}

export function esc(s: string | number | undefined): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
