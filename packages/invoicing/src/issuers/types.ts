export interface InvoiceIssuerScope { ownerRef: string }
export interface InvoiceIssuerKeyring { activeKeyId: string; keys: Readonly<Record<string, string>> }
export interface InvoiceIssuerVerification { credentialRef: string }
export interface InvoiceIssuerVerifier {
  provider: string
  verify(credentials: Readonly<Record<string, string>>): Promise<InvoiceIssuerVerification>
}
export interface ConnectInvoiceIssuerInput {
  operationId: string
  provider: string
  credentials: Readonly<Record<string, string>>
  currencies: readonly string[]
  languages: readonly string[]
}
export interface InvoiceIssuer {
  id: string
  ownerRef: string
  provider: string
  operationId: string
  credentialRef: string
  currencies: string[]
  languages: string[]
  active: boolean
  verifiedAt: Date
  createdAt: Date
}
export interface InvoiceIssuerListInput { limit: number; cursor?: string | null }
export interface InvoiceIssuerPage { items: InvoiceIssuer[]; nextCursor: string | null }
