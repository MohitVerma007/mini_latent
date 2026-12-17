export const faultPointNames = [
  'afterTmpWrite',
  'afterRename',
  'beforeDbCommit',
  'afterDbCommit',
  'beforeFinalizeCommit',
] as const;
export type FaultPointName = (typeof faultPointNames)[number];

export interface FaultPoints {
  hit(name: FaultPointName): void;
}

export const noOpFaultPoints: FaultPoints = { hit: () => undefined };

export function createThrowFaultPoints(point: FaultPointName): FaultPoints {
  return {
    hit(name) {
      if (name === point) throw new Error(`Injected fault at ${name}`);
    },
  };
}

export function createEnvironmentFaultPoints(
  env: NodeJS.ProcessEnv = process.env,
): FaultPoints {
  const configured = env.FAULT_POINT;
  if (
    configured &&
    !(faultPointNames as readonly string[]).includes(configured)
  ) {
    throw new Error(`Invalid FAULT_POINT: ${configured}`);
  }
  return {
    hit(name) {
      if (configured === name) process.kill(process.pid, 'SIGKILL');
    },
  };
}
