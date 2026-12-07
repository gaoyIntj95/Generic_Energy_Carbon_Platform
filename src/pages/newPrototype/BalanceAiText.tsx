export function BalanceAiText({ text, fallback }: { text?: string; fallback?: string }) {
  return text ? <><strong>AI 研判 </strong>{text}</> : fallback;
}
