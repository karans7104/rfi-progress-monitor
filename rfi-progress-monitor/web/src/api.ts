export type Role = 'admin' | 'contractor' | 'engineer' | 'pm';
export type Status =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'SCHEDULED'
  | 'INSPECTED'
  | 'APPROVED'
  | 'REJECTED'
  | 'PARTLY_APPROVED'
  | 'REVOKED';

export interface User {
  id: number;
  username: string;
  name: string;
  role: Role;
  company: string | null;
}

export interface Layer {
  id: number;
  code: string;
  name: string;
  seq: number;
  curing_hours: number;
}

export interface Pkg {
  id: number;
  code: string;
  name: string;
  start_m: number;
  end_m: number;
  contractor_company: string;
  engineers: Array<{ id: number; name: string }>;
}

export interface Meta {
  user: User;
  layers: Layer[];
  packages: Pkg[];
  variants: Array<'A' | 'B' | 'D'>;
  minLengthM: number;
  serverNow: string;
  testClockAllowed: boolean;
}

export interface Rfi {
  id: number;
  number: string;
  rfiNumber: string;
  revision: number;
  packageId: number;
  packageCode: string;
  layerId: number;
  layerCode: string;
  layerName: string;
  from: number;
  to: number;
  fromChainage: string;
  toChainage: string;
  lengthM: number;
  requestedFrom: number;
  requestedTo: number;
  status: Status;
  description: string;
  createdByName: string;
  submittedAt: string | null;
  scheduledFor: string | null;
  inspectedAt: string | null;
  inspectionNotes: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  decisionReason: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
  atRisk: boolean;
  atRiskReason: string | null;
  parentId: number | null;
  supersededBy: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  waitingHours: number | null;
  overdue: boolean;
}

export interface AuditEntry {
  id: number;
  at: string;
  user_name: string;
  entity?: string;
  entity_id?: string;
  action: string;
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
}

export interface RfiDetail {
  rfi: Rfi;
  parent: { id: number; number: string; status: Status; reason: string | null } | null;
  family: Rfi[];
  history: AuditEntry[];
  actions: string[];
  canEdit: boolean;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: any,
  ) {
    super(message);
  }
}

const KEY = 'rfi.session';

export const session = {
  get(): string | null {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  },
  set(v: string | null) {
    try {
      if (v) localStorage.setItem(KEY, v);
      else localStorage.removeItem(KEY);
    } catch {
      /* private mode */
    }
  },
};

let onUnauthorized: () => void = () => undefined;
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const jwt = session.get();
  if (jwt) headers.Authorization = `Bearer ${jwt}`;
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/login')) onUnauthorized();
    const e = data?.error ?? {};
    throw new ApiError(res.status, e.code ?? 'ERROR', e.message ?? `Request failed (${res.status})`, e.details);
  }
  return data as T;
}
