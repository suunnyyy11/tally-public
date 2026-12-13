import { expect, type Page } from "@playwright/test";

const MAILPIT = "http://127.0.0.1:54324";

/** Signs in a brand-new user (unique email) through the real magic-link flow via local Mailpit. */
export async function signInFresh(page: Page): Promise<string> {
  return signInAs(page, `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`);
}

/** Signs in an existing or new user by email through the real magic-link flow via local Mailpit. */
export async function signInAs(page: Page, email: string): Promise<string> {
  // Clear older mail for this address so an expired link is never picked up.
  await page.request.delete(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();

  let link: string | undefined;
  await expect
    .poll(
      async () => {
        const search = await page.request.get(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
        const { messages } = (await search.json()) as { messages: { ID: string }[] };
        if (!messages?.length) return false;
        const msg = await page.request.get(`${MAILPIT}/api/v1/message/${messages[0].ID}`);
        const body = (await msg.json()) as { Text?: string; HTML?: string };
        const found = `${body.Text ?? ""} ${body.HTML ?? ""}`.match(/https?:\/\/[^\s"<>]*\/auth\/v1\/verify[^\s"<>]*/);
        link = found?.[0].replace(/&amp;/g, "&");
        return !!link;
      },
      { timeout: 20_000 },
    )
    .toBe(true);

  await page.goto(link!);
  await expect(page).toHaveURL(/127\.0\.0\.1:3000\/$|localhost:3000\/$/);
  return email;
}
