import { accountsDbSchema, type AccountsDbSchema } from '@openprim/ledger/accounts'
import { programsDbSchema, type ProgramsDbSchema } from '../programs/schema.js'
import { programConversion, programConversionLine, programBuyerUsage } from './tables.js'

export { programConversion, programConversionLine, programBuyerUsage } from './tables.js'
export type ProgramConversionsSchema = ProgramsDbSchema & AccountsDbSchema & {
  programConversion: typeof programConversion
  programConversionLine: typeof programConversionLine
  programBuyerUsage: typeof programBuyerUsage
}
export const programConversionsSchema: ProgramConversionsSchema = {
  ...programsDbSchema, ...accountsDbSchema, programConversion, programConversionLine, programBuyerUsage,
}
