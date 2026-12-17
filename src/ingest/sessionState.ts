export type SessionState = 'OPEN' | 'FINALIZED';

export function canTransitionSession(
  from: SessionState,
  to: SessionState,
): boolean {
  return from === 'OPEN' && to === 'FINALIZED';
}
