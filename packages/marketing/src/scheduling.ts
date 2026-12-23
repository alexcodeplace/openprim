import { requireCapability, type MarketingAdapter, type SendCampaignOpts, type SendCampaignResult } from './index.js'

export type SchedulingCapable = {
  scheduleCampaign(campaignId: string, scheduledAt: string, opts?: SendCampaignOpts): Promise<void | SendCampaignResult>
}

export function asSchedulingCapable(adapter: MarketingAdapter): SchedulingCapable {
  return adapter as MarketingAdapter & SchedulingCapable
}

/**
 * `@openprim/marketing/brevo` needs `opts`: it checks who may get the campaign when you schedule it, and returns who does.
 * With `@openprim/marketing/self-managed` the check is in the `sendCampaign` that you call at that time.
 */
export async function scheduleCampaign(
  adapter: MarketingAdapter,
  campaignId: string,
  scheduledAt: string,
  opts?: SendCampaignOpts,
): Promise<void | SendCampaignResult> {
  requireCapability(adapter, 'scheduling')
  return asSchedulingCapable(adapter).scheduleCampaign(campaignId, scheduledAt, opts)
}
