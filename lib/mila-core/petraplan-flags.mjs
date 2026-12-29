// Pure configuration functions: the existing legacy routes import only this module.
export function isLocalPreviewEnabled(env=process.env) {
  return env.MILA_PETRAPLAN_LOCAL_PREVIEW==='1' && env.NODE_ENV==='development' && !env.VERCEL && !env.NETLIFY && !env.NETLIFY_LOCAL
}
export function isLocalReviewEnabled(env=process.env) {
  return isLocalPreviewEnabled(env)&&env.MILA_PETRAPLAN_LOCAL_REVIEW==='1'
}
export function isLegacyPreviewEnabled(env=process.env) {
  return isLocalPreviewEnabled(env)&&!isLocalReviewEnabled(env)
}
export function legacyRoutePaused(env=process.env) {
  return isLocalReviewEnabled(env)
}
