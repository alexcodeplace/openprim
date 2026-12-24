import type * as payouts from '@openprim/affiliate/payouts'
import type * as conversions from '@openprim/commerce-marketplace/conversions'
import type * as programs from '@openprim/commerce-marketplace/programs'
import type * as welcome from '@openprim/commerce-marketplace/welcome'
import type * as accounts from '@openprim/ledger/accounts'
import { expectTypeOf, it } from 'vitest'
import type * as wire from './wire.js'

// `pnpm typecheck` fails here when a server package changes its answer.
it('has the types that the server packages answer with', () => {
  expectTypeOf<wire.EnrollAffiliateInput>().toEqualTypeOf<programs.EnrollAffiliateInput>()
  expectTypeOf<wire.CreateProgramLinkInput>().toEqualTypeOf<programs.CreateProgramLinkInput>()
  expectTypeOf<wire.SetProgramLinkActiveInput>().toEqualTypeOf<programs.SetProgramLinkActiveInput>()
  expectTypeOf<wire.ProgramEnrollment>().toEqualTypeOf<programs.ProgramEnrollment>()
  expectTypeOf<wire.ProgramLinkPage>().toEqualTypeOf<programs.ProgramLinkPage>()
  expectTypeOf<wire.ProgramConversionPage>().toEqualTypeOf<conversions.ProgramConversionPage>()
  expectTypeOf<wire.ReferralWelcome>().toEqualTypeOf<welcome.ReferralWelcome>()
  expectTypeOf<wire.AccountBalance>().toEqualTypeOf<accounts.AccountBalance>()
  expectTypeOf<wire.ReviewedPayout>().toEqualTypeOf<payouts.ReviewedPayout>()
})
