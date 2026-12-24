import { readdir, readFile } from "node:fs/promises";
import { evaluate } from "@mdx-js/mdx";
import { isValidElement, type ComponentProps, type ReactNode } from "react";
import * as runtime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { CopyIcon } from "lucide-react";
import { parse } from "yaml";
import { z } from "zod";
import remarkGfm from "remark-gfm";
import rehypeSlug from "rehype-slug";
import type { Root } from "hast";
import { toString } from "hast-util-to-string";
import { visit } from "unist-util-visit";
import { highlight } from "sugar-high";
import { lang } from "sugar-high/lang";
import { site } from "../src/lib/blog.ts";

const frontmatter = z
  .object({
    title: z.string().trim().min(1),
    date: z.string().date(),
    updated: z.string().date().optional(),
    draft: z.boolean().default(false),
    description: z.string().optional(),
    author: z.string().optional(),
    image: z.string().optional(),
    seoTitle: z.string().optional(),
  })
  .refine((p) => !p.updated || p.updated >= p.date, "updated liegt vor date");

function CodeBlock({ children }: ComponentProps<"pre">) {
  if (
    !isValidElement<ComponentProps<"code"> & { "data-meta"?: string }>(children) ||
    typeof children.props.children !== "string"
  )
    return <pre>{children}</pre>;

  const fence = children.props.className?.match(/language-([\w#+.-]+)/)?.[1];
  const language = (fence && lang(fence)) || "plaintext";
  const meta = children.props["data-meta"] || "";
  const match = /(?:^|\s)title=(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(meta);
  const title = match?.slice(1).find(Boolean);
  const html = highlight(children.props.children.replace(/\n$/, ""), { lang: language });

  return (
    <figure className="vb-code" data-lang={language}>
      <figcaption className="vb-code-bar">
        {title && <span className="vb-code-title">{title}</span>}
        <span className="vb-code-lang">{fence || "text"}</span>
        <span className="vb-copy-status" aria-live="polite" />
        <button type="button" className="vb-copy" aria-label="Code kopieren" title="Code kopieren">
          <CopyIcon size={16} />
        </button>
      </figcaption>
      <pre>
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </figure>
  );
}

function Callout({ title, type = "note", children }: { title?: string; type?: string; children?: ReactNode }) {
  return (
    <aside className="vb-callout" data-type={type}>
      {title && <p className="vb-callout-title">{title}</p>}
      {children}
    </aside>
  );
}

async function readPost(file: string) {
  try {
    const slug = z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .parse(file.slice(0, -4));
    const input = await readFile("content/blog/" + file, "utf8");
    const parts = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(input);
    if (!parts) throw new Error("Frontmatter fehlt");
    const fields = frontmatter.parse(parse(parts[1]));
    const source = input.slice(parts[0].length);
    const toc: { id: string; text: string; depth: number }[] = [];

    function headings() {
      return (tree: Root) => {
        visit(tree, "element", (node) => {
          const { id, className } = node.properties;
          if (node.tagName === "code" && node.data?.meta) node.properties.dataMeta = node.data.meta;
          if (!/^h[234]$/.test(node.tagName) || typeof id !== "string") return;
          const depth = Number(node.tagName[1]);
          if (depth < 4 && !(Array.isArray(className) && className.includes("sr-only"))) {
            toc.push({ id, text: toString(node), depth });
          }
          node.children = [
            {
              type: "element",
              tagName: "a",
              properties: { href: "#" + id, className: ["vb-anchor"] },
              children: node.children,
            },
          ];
        });
      };
    }

    const { default: Content } = await evaluate(source, {
      ...runtime,
      remarkPlugins: [
        remarkGfm,
        () => (tree) => {
          if (tree.children.some((child: { type: string }) => child.type === "mdxjsEsm"))
            throw new Error("Keine Imports oder Exports in Beiträgen");
        },
      ],
      rehypePlugins: [rehypeSlug, headings],
    });
    const html = renderToStaticMarkup(
      <Content
        components={{
          Callout,
          pre: CodeBlock,
          table: (props) => (
            <div className="vb-table">
              <table {...props} />
            </div>
          ),
          img: (props) => <img alt="" loading="lazy" decoding="async" {...props} />,
          a: (props) => (
            <a
              {...(/^https?:\/\//.test(props.href ?? "") && { target: "_blank", rel: "noopener noreferrer" })}
              {...props}
            />
          ),
        }}
      />,
    );
    const path = "/blog/" + slug;
    const words = source
      .replace(/```[\s\S]*?```|<[^>]+>/g, " ")
      .split(/\s+/)
      .filter(Boolean);
    return { ...fields, slug, path, url: site + path, minutes: Math.max(1, Math.round(words.length / 220)), toc, html };
  } catch (error) {
    throw new Error(`content/blog/${file}: ${error}`, { cause: error });
  }
}

export async function readPosts(includeDrafts: boolean) {
  const files = (await readdir("content/blog")).filter((name) => name.endsWith(".mdx"));
  const posts = await Promise.all(files.map(readPost));
  return posts
    .filter((post) => includeDrafts || !post.draft)
    .sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
}
