import { createFileRoute } from "@tanstack/react-router";
import posts from "virtual:posts";
import { Metadata } from "@/components/metadata";
import { blogDescription, formatDate } from "@/lib/blog";
import styles from "@/blog.css?url";

export const Route = createFileRoute("/blog/")({ component: Blog });

function Blog() {
  return (
    <main>
      <Metadata page="blog" />
      <link rel="stylesheet" href={styles} precedence="blog" />
      <div className="vb-root vb-index">
        <header className="vb-header">
          <h1 className="vb-title">Blog</h1>
          <p className="vb-description">{blogDescription}</p>
        </header>
        {posts.length ? (
          <ul className="vb-list">
            {posts.map((post) => (
              <li className="vb-item" key={post.slug}>
                <a href={post.path}>
                  <time dateTime={post.date}>{formatDate(post.date)}</time>
                  <div>
                    <span className="vb-item-title">
                      {post.title}
                      {post.draft && <span className="vb-badge">Entwurf</span>}
                    </span>
                    {post.description && <p className="vb-item-desc">{post.description}</p>}
                  </div>
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="vb-empty">Noch keine Beiträge.</p>
        )}
        <footer className="vb-footer">
          <a href="/blog/rss.xml">RSS</a>
        </footer>
      </div>
    </main>
  );
}
