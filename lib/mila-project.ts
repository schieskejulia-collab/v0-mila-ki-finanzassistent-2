// The public project reference is not a credential. Never fall back to another project.
const MILA_SUPABASE_ORIGIN = 'https://fivygrmtgenoiafvfmzk.supabase.co'

export function isMilaSupabaseUrl(value: unknown): value is string {
  return typeof value === 'string' &&
    (value.trim() === MILA_SUPABASE_ORIGIN || value.trim() === MILA_SUPABASE_ORIGIN + '/')
}
