import { useEffect, useState } from "react";
import { z } from "zod";
import { errorResponse } from "../../shared/skills";
export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  method = "GET",
  body?: unknown,
) {
  const response = await fetch("/api/" + path, {
    method,
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const value: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw new RequestError(
      response.status,
      errorResponse.safeParse(value).data?.message ?? "Request failed.",
    );
  return schema.parse(value);
}
export function useResource<T>(
  path: string | null,
  schema: z.ZodType<T>,
  revision = 0,
) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (path === null) return;
    let active = true;
    request(path, schema)
      .then((value) => {
        if (active) setData(value);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [path, schema, revision]);
  return { data, setData, error };
}
export function ago(date: string) {
  const seconds = Math.max(0, (Date.now() - Date.parse(date)) / 1000);
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h ago";
  return Math.floor(seconds / 86400) + "d ago";
}
