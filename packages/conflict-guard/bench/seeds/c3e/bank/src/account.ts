export function accountMask(account: string): string {
  return account.slice(-4).padStart(account.length, "*");
}
