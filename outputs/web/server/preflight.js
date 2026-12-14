/** What a hosted copy cannot do without. Better to refuse to start, saying why, than to fail on the first sign-up. */
export function productionProblems(env) {
  const missing = ['DATABASE_URL', 'APP_ORIGIN', 'AUTH_JWT_PRIVATE_KEY', 'RESEND_API_KEY', 'MAIL_FROM'].filter((k) => !env[k])
  const problems = missing.map((k) => `${k} is not set`)
  if (env.APP_ORIGIN && !env.APP_ORIGIN.startsWith('https://')) problems.push('APP_ORIGIN must be the https:// address people use')
  return problems
}
