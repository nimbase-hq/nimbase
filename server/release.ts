import { sql } from "drizzle-orm";
import { skillVersion as version, skill } from "./db/schema.js";
export const released = sql`(${version.review} is null or ${version.review} in ('warning','approved'))`;
export const publishedDescription = sql<string>`coalesce(${version.description},${skill.description})`;
export const available = sql`exists(select 1 from ${version} where ${version.skillId}=${skill.id} and ${released})`;
