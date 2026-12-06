/** Supabase Auth zwraca komunikaty po angielsku — tłumaczymy znane na polski. */
export function translateAuthError(message: string | null | undefined): string {
  const raw = (message ?? "").toLowerCase();
  if (raw.includes("invalid login credentials")) return "Nieprawidłowy email lub hasło";
  if (raw.includes("user already registered") || raw.includes("already been registered"))
    return "Konto z tym adresem email już istnieje";
  if (raw.includes("email not confirmed")) return "Potwierdź adres email — sprawdź skrzynkę";
  if (raw.includes("password should be at least")) return "Hasło musi mieć co najmniej 6 znaków";
  if (raw.includes("unable to validate email") || raw.includes("invalid email"))
    return "Nieprawidłowy adres email";
  if (raw.includes("rate limit") || raw.includes("too many requests"))
    return "Za dużo prób — odczekaj chwilę i spróbuj ponownie";
  if (raw.includes("signup") && raw.includes("disabled")) return "Rejestracja jest wyłączona";
  if (raw.includes("network") || raw.includes("fetch")) return "Brak połączenia z serwerem — spróbuj ponownie";
  return message?.trim() ? `Błąd logowania: ${message}` : "Nieznany błąd — spróbuj ponownie";
}
