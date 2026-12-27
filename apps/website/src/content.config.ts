import { glob } from "astro/loaders";
import { z } from "astro/zod";
import { defineCollection } from "astro:content";

// YAML liest unquotierte Datumsangaben als Date.
const day = z.preprocess(
  (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : value),
  z.iso.date(),
);

const blog = defineCollection({
  loader: glob({ base: "./content/blog", pattern: "*.mdx", generateId: ({ entry }) => entry.slice(0, -4) }),
  schema: z
    .strictObject({
      title: z.string().trim().min(1),
      date: day,
      updated: day.optional(),
      draft: z.boolean().default(false),
      description: z.string().optional(),
      author: z.string().optional(),
      image: z.string().optional(),
      seoTitle: z.string().optional(),
    })
    .refine((post) => !post.updated || post.updated >= post.date, "updated liegt vor date"),
});

export const collections = { blog };
