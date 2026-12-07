import { useLocation, useNavigate } from 'react-router-dom';
import { DEFAULT_DATA_YEAR } from '../../mocks/annualData';
import { isDataYear } from '../../modules/data-management/dataYear';

export function useDataYear() {
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const requested = params.get('year') ?? '';
  const year = isDataYear(requested) ? Number(requested) : DEFAULT_DATA_YEAR;
  const changeYear = (next: string, period?: { month: string; grain: string }) => {
    if (!isDataYear(next)) return;
    const query = new URLSearchParams();
    if (params.has('tab')) query.set('tab', params.get('tab')!);
    query.set('year', next);
    if (period) { query.set('month', period.month); query.set('grain', period.grain); }
    navigate({ pathname: location.pathname, search: `?${query}` });
  };
  return [String(year), changeYear] as const;
}
