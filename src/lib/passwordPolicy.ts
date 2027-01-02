export const PASSWORD_POLICY_HINT =
  'Min 8 chars, including uppercase, lowercase, number, and special character.';

/** Same rules as `validatePasswordPolicy` on the server. Returns the problem, or null when the password is fine. */
export function validatePasswordClient(pwd: string): string | null {
  if (pwd.length < 8) return 'Password must be at least 8 characters';
  if (!/[A-Z]/.test(pwd)) return 'Include at least one uppercase letter';
  if (!/[a-z]/.test(pwd)) return 'Include at least one lowercase letter';
  if (!/[0-9]/.test(pwd)) return 'Include at least one number';
  if (!/[^A-Za-z0-9]/.test(pwd)) return 'Include at least one special character';
  return null;
}
