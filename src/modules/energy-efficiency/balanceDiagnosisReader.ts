import type { DiagnosisVersion } from '../../../server/balance-ai/deepDiagnosis';
import { requestAssistant } from './assistantRequest';

type VersionResponse = {
  result: DiagnosisVersion;
  assessment?: DiagnosisVersion;
  pending: boolean;
  latestRevision: number;
  display: { label: string; action: string };
};

// Each open report owns a reader. A newer selection supersedes in-flight reads, including A → B → A.
export function createBalanceDiagnosisReader() {
  let selection = 0;
  return async (analysisId: string, revision?: number) => {
    const current = ++selection;
    try {
      const response = await requestAssistant<VersionResponse>('diagnosis-version', { analysisId, revision });
      if (current !== selection) return;
      if (response.result.analysisId !== analysisId || revision !== undefined && response.result.revision !== revision) {
        throw new Error('服务返回了其他分析或版本，请重新读取。');
      }
      return response;
    } catch (error) {
      if (current === selection) throw error;
    }
  };
}
