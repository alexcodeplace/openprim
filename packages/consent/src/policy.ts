export interface PrivacyPolicyInput {
  siteName: string
  contactEmail: string
  jurisdiction?: string
  dataCollected: string[]
  thirdParties?: Array<{ name: string; purpose: string }>
  cookies?: Array<{ name: string; purpose: string; durationDays?: number }>
}

/** A draft in Markdown to start from. It is no legal advice. Your texts go into it unchanged. */
export function generatePrivacyPolicy(input: PrivacyPolicyInput): string {
  const lines: string[] = [
    `# Privacy Policy — ${input.siteName}`,
    '',
    `**Contact:** ${input.contactEmail}`,
  ]
  if (input.jurisdiction) {
    lines.push('', `**Jurisdiction:** ${input.jurisdiction}`)
  }
  lines.push('', '## Data We Collect', '')
  for (const item of input.dataCollected) {
    lines.push(`- ${item}`)
  }
  if (input.thirdParties?.length) {
    lines.push('', '## Third Parties', '')
    for (const tp of input.thirdParties) {
      lines.push(`- **${tp.name}** — ${tp.purpose}`)
    }
  }
  if (input.cookies?.length) {
    lines.push('', '## Cookies', '')
    for (const c of input.cookies) {
      const duration = c.durationDays !== undefined ? ` (${c.durationDays} days)` : ''
      lines.push(`- **${c.name}** — ${c.purpose}${duration}`)
    }
  }
  return lines.join('\n')
}
