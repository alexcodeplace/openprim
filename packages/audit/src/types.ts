export type AuditEvent = {
  actorId?: string | null
  actorType?: string | null
  actorLabel?: string | null
  action: string
  entityType: string
  entityId: string
  metadata?: Record<string, unknown> | null
  ip?: string | null
  tenantId?: string | null
}

export type LogAuditResult = {
  logged: boolean
  id?: string
  error?: unknown
}

export type AuditRecord = {
  id: string
  actorId: string | null
  actorType: string | null
  actorLabel: string | null
  action: string
  entityType: string
  entityId: string
  metadata: Record<string, unknown> | null
  ip: string | null
  tenantId: string | null
  createdAt: Date
}

export type ListAuditFilter = {
  /** **Without it, you get the entries of all your customers.** Take it from the session of the person who asks, or say `allTenants`. */
  tenantId?: string
  /** The entries of everybody, for your own staff, or for an app without customers or teams. */
  allTenants?: true
  actorId?: string
  entityType?: string
  entityId?: string
  action?: string
  from?: Date
  to?: Date
  /** Part of the action, entity type or actor label. On D1, upper and lower case are the same for A to Z only. */
  q?: string
  limit?: number
  cursor?: string
}

export type ListAuditResult = {
  items: AuditRecord[]
  nextCursor: string | null
}

export type AuditCursor = {
  createdAt: string
  id: string
}
