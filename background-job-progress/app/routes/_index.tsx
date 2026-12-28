import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json, redirect } from "@remix-run/node";
import {
  Form,
  useActionData,
  useLoaderData,
  useNavigation,
  useRevalidator,
} from "@remix-run/react";
import { useEffect } from "react";

import {
  client,
  deleteTrial,
  isTrialLimit,
  readExport,
  sessions,
} from "~/export.server";

export const headers = () => ({ "Cache-Control": "private, no-store" });

export async function loader({ request }: LoaderFunctionArgs) {
  const session = await sessions.getSession(request.headers.get("Cookie"));
  const ticket = session.get("ticket");
  const formId = ticket?.formId ?? null;
  if (!ticket)
    return json({ status: "new", attempts: 0, formId }, { headers: headers() });

  try {
    const run = await readExport(ticket);
    return json(
      {
        status: run?.status ?? "ready",
        attempts: run?.attempts.length ?? 0,
        formId,
      },
      { headers: headers() },
    );
  } catch (error) {
    const status = isTrialLimit(error) ? "limited" : "unavailable";
    return json({ status, attempts: null, formId }, { headers: headers() });
  }
}

export async function action({ request }: ActionFunctionArgs) {
  if (request.method !== "POST") throw new Response(null, { status: 405 });
  if (request.headers.get("Origin") !== new URL(request.url).origin) {
    throw new Response(null, { status: 403 });
  }
  const session = await sessions.getSession(request.headers.get("Cookie"));
  const ticket = session.get("ticket");
  const form = await request.formData();
  // Another tab can replace the trial while this form is still open.
  if (form.get("formId") !== (ticket?.formId ?? null)) {
    return json(
      "The trial changed. Check the current trial before continuing.",
      {
        status: 409,
      },
    );
  }
  const intent = form.get("intent");
  try {
    if (intent === "prepare" && !ticket) {
      const { id, token } = await client().trials.create();
      session.set("ticket", { id, token, formId: crypto.randomUUID() });
      return redirect("/", {
        headers: { "Set-Cookie": await sessions.commitSession(session) },
      });
    }
    if (intent === "start" && ticket) {
      // Reuse this key on a double click or if we lose the acknowledgement.
      await client(ticket).runs.create("worker-crash", {
        input: { rows: 200 },
        idempotencyKey: "export-" + ticket.id,
      });
      return redirect("/");
    }
    if (intent === "clear" && ticket) {
      await deleteTrial(ticket);
      return redirect("/", {
        headers: { "Set-Cookie": await sessions.destroySession(session) },
      });
    }
  } catch (error) {
    if (isTrialLimit(error)) return json("limited", { status: 429 });
    return json("Could not confirm the request. Refresh to check its status.", {
      status: 503,
    });
  }
  throw new Response(null, { status: 400 });
}

export default function Export() {
  const { status, attempts, formId } = useLoaderData<typeof loader>();
  const error = useActionData<typeof action>();
  const navigation = useNavigation();
  const revalidator = useRevalidator();
  const limited = status === "limited" || error === "limited";
  const pending =
    !limited &&
    [
      "queued",
      "starting",
      "running",
      "retry_wait",
      "cancel_requested",
    ].includes(status);

  useEffect(() => {
    if (!pending || revalidator.state !== "idle") return;
    const timer = setTimeout(() => revalidator.revalidate(), 5000);
    return () => clearTimeout(timer);
  }, [pending, revalidator]);

  return (
    <main
      style={{ fontFamily: "system-ui", maxWidth: 520, margin: "4em auto" }}
    >
      <h1>Export a report</h1>
      <p>
        This example sends a fixed request for 200 sample rows to a free
        Primitive trial. The worker stops after writing the file, then retries.
        You can reload this page without starting over.
      </p>
      <p role="status">
        Status: {status}.{attempts !== null ? ` Attempts: ${attempts}.` : null}
      </p>
      {pending ? (
        <p>
          Refresh for progress. With JavaScript the page checks every five
          seconds.
        </p>
      ) : null}
      {status === "succeeded" ? <a href="/report.csv">Download CSV</a> : null}
      {status === "unavailable" && !limited ? (
        <p>
          Refresh to retry or delete the trial. Trials expire after one hour.
        </p>
      ) : null}
      {limited ? (
        <p role="alert">
          Free trial limit reached (HTTP 429). Stop here. If you already have a
          trial, reload this page later to check it without submitting again.
        </p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : null}
      <Form method="post">
        {formId ? <input type="hidden" name="formId" value={formId} /> : null}
        <fieldset disabled={navigation.state !== "idle"}>
          <legend>Export controls</legend>
          {status === "new" ? (
            <button name="intent" value="prepare" disabled={limited}>
              Prepare free trial
            </button>
          ) : (
            <>
              {status === "ready" ? (
                <button name="intent" value="start" disabled={limited}>
                  Start export
                </button>
              ) : null}
              <button name="intent" value="clear">
                Delete trial
              </button>
            </>
          )}
        </fieldset>
      </Form>
    </main>
  );
}
