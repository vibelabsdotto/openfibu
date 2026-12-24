import { createFileRoute, notFound } from "@tanstack/react-router";
import posts from "virtual:posts";
import { Metadata } from "@/components/metadata";
import { formatDate, postImage, type Post } from "@/lib/blog";
import styles from "@/blog.css?url";
import script from "@/article.js?url&no-inline";

export const Route = createFileRoute("/blog/$slug")({
  loader: ({ params }) => {
    const post = posts.find((p) => p.slug === params.slug);
    if (!post) throw notFound();
    return post;
  },
  component: Article,
});

function structuredData(post: Post) {
  return JSON.stringify({
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.description,
    datePublished: post.date,
    dateModified: post.updated ?? post.date,
    url: post.url,
    mainEntityOfPage: post.url,
    image: postImage(post),
    inLanguage: "de",
    author: post.author ? { "@type": "Person", name: post.author } : undefined,
  }).replace(/</g, "\\u003c");
}

function Article() {
  const post = Route.useLoaderData();
  const others = posts.filter((p) => p.slug !== post.slug).slice(0, 4);
  return (
    <main>
      <Metadata page="post" post={post} />
      <link rel="stylesheet" href={styles} precedence="blog" />
      <script src={script} defer />
      <div className="vb-root vb-post">
        <div className="vb-post-grid">
          <article className="vb-article">
            <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData(post) }} />
            <a href="/blog" className="vb-back">
              ← Alle Beiträge
            </a>
            <header className="vb-post-header">
              <h1 className="vb-title">{post.title}</h1>
              <div className="vb-meta">
                <time dateTime={post.date}>{formatDate(post.date)}</time>
                <span aria-hidden="true">·</span>
                <span>{post.minutes} Min. Lesezeit</span>
                {post.updated && post.updated !== post.date && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Aktualisiert <time dateTime={post.updated}>{formatDate(post.updated)}</time>
                    </span>
                  </>
                )}
                {post.draft && <span className="vb-badge">Entwurf</span>}
              </div>
            </header>
            {post.image && <img className="vb-cover" src={post.image} alt="" />}
            <div className="vb-prose" dangerouslySetInnerHTML={{ __html: post.html }} />
          </article>
          {(post.toc.length > 1 || others.length > 0) && (
            <aside className="vb-sidebar">
              <div className="vb-sidebar-inner">
                {post.toc.length > 1 && (
                  <nav className="vb-toc" aria-label="Auf dieser Seite">
                    <p className="vb-sidebar-heading">Auf dieser Seite</p>
                    <ul>
                      {post.toc.map((h) => (
                        <li key={h.id} data-depth={h.depth}>
                          <a href={"#" + h.id}>{h.text}</a>
                        </li>
                      ))}
                    </ul>
                  </nav>
                )}
                {others.length > 0 && (
                  <nav className="vb-more" aria-label="Weitere Beiträge">
                    <p className="vb-sidebar-heading">Weitere Beiträge</p>
                    <ul>
                      {others.map((p) => (
                        <li key={p.slug}>
                          <a href={p.path}>
                            <span>{p.title}</span>
                            <time dateTime={p.date}>{formatDate(p.date)}</time>
                          </a>
                        </li>
                      ))}
                    </ul>
                  </nav>
                )}
              </div>
            </aside>
          )}
        </div>
      </div>
    </main>
  );
}
