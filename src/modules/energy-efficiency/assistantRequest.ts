// 本地助手的分析、问答、上传和情景计算共用失败恢复约定。
export async function requestAssistant<T>(endpoint: string, input: unknown, timeoutMs = ['answer', 'opening', 'budget-diagnose', 'budget-scenario', 'budget-retry'].includes(endpoint) ? 90_000 : 30_000): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('本次请求超时，请重试。'));
        controller.abort();
      }, timeoutMs);
    });
    const operation = async () => {
      const response = await fetch('/api/balance-ai/' + endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input), signal: controller.signal,
      });
      const result = await response.json().catch(() => { throw new Error('服务未返回可用结果，请重试。'); }) as T & { message?: string };
      if (!response.ok) throw new Error(result?.message ?? '本次请求未完成，请重试。');
      return result;
    };
    return await Promise.race([operation(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
