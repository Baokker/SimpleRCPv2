export function plate(registration: string): string {
  return registration.replace(/\s+/g, "").toUpperCase();
}
