export const CoworkToolSecurityMode = {
  Safe: 'safe',
  Cautious: 'cautious',
  Open: 'open',
} as const;

export type CoworkToolSecurityMode =
  typeof CoworkToolSecurityMode[keyof typeof CoworkToolSecurityMode];

export const DEFAULT_COWORK_TOOL_SECURITY_MODE: CoworkToolSecurityMode = CoworkToolSecurityMode.Safe;

export const isCoworkToolSecurityMode = (value: unknown): value is CoworkToolSecurityMode => {
  return value === CoworkToolSecurityMode.Safe
    || value === CoworkToolSecurityMode.Cautious
    || value === CoworkToolSecurityMode.Open;
};

