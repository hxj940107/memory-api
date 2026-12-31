export type ChatTurnState = "processing" | "completed" | "retryable_failed" | "outcome_unknown" | "missing" | "input_expired";

export type ChatTurnResponse = {
  turn_state?: ChatTurnState;
  conversation_id?: string;
  user_message_id?: string | null;
  assistant_message_id?: unknown;
  processing?: boolean;
};

export function chatTurnPresentation(state: ChatTurnState | undefined) {
  switch (state) {
    case "processing":
      return { status: "syncing", notice: "小C还在回复，消息会自动同步。" } as const;
    case "retryable_failed":
      return { status: "failed", notice: "原消息已保存，点重试可以接着等这条回复。" } as const;
    case "missing":
      return { status: "failed", notice: "暂未找到已保存的消息。你可以用原消息点重试。" } as const;
    case "outcome_unknown":
      return { status: "uncertain", notice: "暂时无法确认这次回复是否完成。若有迟到的回复，会自动同步。" } as const;
    case "input_expired":
      return { status: "expired", notice: "这条消息的临时文件内容已过期，需要重新选择文件。" } as const;
    case "completed":
      return { status: "sent", notice: null } as const;
    default:
      return null;
  }
}
