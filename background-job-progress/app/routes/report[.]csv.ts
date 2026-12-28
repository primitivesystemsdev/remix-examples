import type { LoaderFunctionArgs } from "@remix-run/node";

import { client, isTrialLimit, readExport, sessions } from "~/export.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const session = await sessions.getSession(request.headers.get("Cookie"));
  const ticket = session.get("ticket");
  if (!ticket) throw new Response(null, { status: 404 });

  try {
    // Never accept a run or file ID from the URL.
    const run = await readExport(ticket);
    const file = run?.artifacts.find((item) => item.name === "report.csv");
    if (run?.status !== "succeeded" || !file) {
      throw new Response(null, { status: 404 });
    }
    const bytes = await client(ticket).artifacts.downloadVerified(file);
    return new Response(Buffer.from(bytes), {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Disposition": 'attachment; filename="report.csv"',
        "Content-Type": "text/csv",
      },
    });
  } catch (error) {
    if (!isTrialLimit(error)) throw error;
    return new Response(
      "Free trial limit reached. Wait, then download the same report again.",
      { status: 429, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
