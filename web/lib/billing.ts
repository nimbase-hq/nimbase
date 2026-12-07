import { z } from "zod";
import { request } from "./api";

export async function openBilling(mode: "setup" | "portal", draft?: string) {
  const result = await request(
    "billing/" + mode,
    z.object({ url: z.url(), session: z.string().nullish() }),
    "POST",
  );
  if (result.session && draft)
    sessionStorage.setItem("billing-invite-" + result.session, draft);
  window.location.assign(result.url);
}
