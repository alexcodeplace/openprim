import type { Querier } from '@openprim/db'
import type { BindReferralInput } from './attribution.js'
import type { SignupCtx, PipelineResult } from './fraud/types.js'
import { registerFraudAdapters } from './fraud/register-all.js'
import { runFraudPipeline } from './fraud/registry.js'

/** The existing signup screening body, shared by actual binding and an authorized incentive retry. */
export async function evaluateReferralSignup(
  db: Querier<Record<string, unknown>>,
  args: BindReferralInput,
  requireEvaluation: boolean,
): Promise<PipelineResult> {
  registerFraudAdapters()

  const signupCtx: SignupCtx = {
    db,
    host: args.host,
    refereeUserId: args.refereeUserId,
    refereeEmail: args.refereeEmail ?? '',
    refereePhone: args.refereePhone,
    visitorId: args.visitorId,
    ipHash: args.ipHash,
    cfBotScore: args.cfBotScore,
  }
  return runFraudPipeline({
    point: 'SIGNUP',
    ctx: signupCtx,
    userId: args.refereeUserId,
    fraudConfig: args.fraudConfig,
    db,
    persistEvents: true,
    requireEvaluation,
  })
}
