// Run only against a local Firebase emulator, never against a real project.
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";

const env = await initializeTestEnvironment({
  projectId: "demo-watch-tower",
  firestore: {
    host: "127.0.0.1",
    port: 8185,
    rules: readFileSync("firestore.rules", "utf8"),
  },
});
try {
  const login = (id, verified = true) =>
    env
      .authenticatedContext(id, {
        email_verified: verified,
        firebase: { sign_in_provider: "google.com" },
      })
      .firestore();
  const owner = login("owner"),
    other = login("other");
  const state = { revision: 1, payload: "{}" };
  const notice = { message: "Maintenance" };
  await env.clearFirestore();
  await assertFails(setDoc(doc(other, "site/notice"), notice));
  await assertFails(setDoc(doc(other, "private/owner"), { uid: "other" }));
  await env.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore(), "private/owner"), { uid: "owner" }),
  );
  await assertSucceeds(getDoc(doc(owner, "private/owner")));
  await assertFails(getDoc(doc(other, "private/owner")));
  await assertFails(setDoc(doc(owner, "private/owner"), { uid: "other" }));
  await assertSucceeds(setDoc(doc(owner, "site/notice"), notice));
  await assertFails(setDoc(doc(other, "site/notice"), notice));
  await assertFails(setDoc(doc(login("owner", false), "site/notice"), notice));
  await assertSucceeds(setDoc(doc(other, "workspaces/other"), state));
  await assertSucceeds(getDoc(doc(other, "workspaces/other")));
  await assertFails(getDoc(doc(owner, "workspaces/other")));
  await assertFails(
    getDoc(doc(env.unauthenticatedContext().firestore(), "workspaces/other")),
  );
  await assertFails(setDoc(doc(other, "workspaces/owner"), state));
  await assertFails(setDoc(doc(other, "workspaces/other"), state));
  await assertSucceeds(
    setDoc(doc(other, "workspaces/other"), { ...state, revision: 2 }),
  );
} finally {
  await env.cleanup();
}
