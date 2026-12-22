import { ok } from "node:assert/strict"
import { tokeniserScript } from "./tokeniser.ts"

Deno.test("no character list of the tokeniser is long enough to overflow a stack", () => {
  const lists = [...tokeniserScript().matchAll(/Lst\(\{(.*?)\}\)/gs)]
  ok(lists.length > 40)
  for (const [, listed] of lists) ok([...listed].length <= 100, listed)
})
