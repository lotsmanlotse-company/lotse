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
  location?: { latitude: number; longitude: number; live_period?: number; horizontal_accuracy?: number; heading?: number };
  edit_date?: number;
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
  /** Live location updates arrive as edits of the original location message. */
  edited_message?: TgMessage;
  callback_query?: TgCallback;
}

export type Button = { text: string; callback_data: string } | { text: string; web_app: { url: string } } | { text: string; url: string };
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

  edit(chatId: number, messageId: number, html: string, keyboard?: Keyboard): Promise<unknown> {
    return this.call("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text: html,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard ? { inline_keyboard: keyboard } : undefined,
    });
  }

  answer(callbackId: string, text?: string): Promise<unknown> {
    return this.call("answerCallbackQuery", { callback_query_id: callbackId, text });
  }

  async sendDocument(chatId: number, filename: string, content: string, caption?: string): Promise<unknown> {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    if (caption) form.append("caption", caption);
    form.append("document", new Blob([content], { type: "text/csv" }), filename);
    const res = await fetch(`${this.base}/bot${this.token}/sendDocument`, { method: "POST", body: form });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!json.ok) console.error(`telegram sendDocument failed: ${res.status} ${json.description ?? ""}`);
    return json;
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
