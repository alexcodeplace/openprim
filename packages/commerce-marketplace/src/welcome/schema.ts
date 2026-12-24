import { promotionsSchema, type PromotionsSchema } from '@openprim/commerce-promotions'
import { programConversionsSchema, type ProgramConversionsSchema } from '../conversions/schema.js'
import { welcomeGrant, welcomeReview } from './tables.js'

export { welcomeGrant, welcomeReview } from './tables.js'
export type WelcomeDbSchema = ProgramConversionsSchema & PromotionsSchema & {
  welcomeGrant: typeof welcomeGrant
  welcomeReview: typeof welcomeReview
}
export const welcomeDbSchema: WelcomeDbSchema = { ...programConversionsSchema, ...promotionsSchema, welcomeGrant, welcomeReview }
