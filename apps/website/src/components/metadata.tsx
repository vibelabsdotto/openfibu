import type { FormPage } from "@/lib/legal-forms";
import { site, blogUrl, blogDescription, postImage, type Post } from "@/lib/blog";

type MetadataProps =
  | { page: "home" | "404" | "blog"; post?: undefined; form?: undefined }
  | { page: "post"; post: Post; form?: undefined }
  | { page: "form"; form: FormPage; post?: undefined };

export function Metadata({ page, post, form }: MetadataProps) {
  const main = page === "home" || page === "404" || page === "form";
  const url = form ? `${site}/${form.slug}` : main ? site : (post?.url ?? blogUrl);
  const seoTitle = form?.seoTitle ?? post?.seoTitle;
  const title = seoTitle ?? (main ? "OpenFibu" : (post?.title ?? "Blog"));
  const description =
    form?.description ?? (main ? "Deine Buchhaltung wird delegierbar." : post ? post.description : blogDescription);
  const image = postImage(post);

  return (
    <>
      <title>{main || seoTitle ? title : title + " | OpenFibu"}</title>
      {description && <meta name="description" content={description} />}
      {page === "404" ? <meta name="robots" content="noindex" /> : <link rel="canonical" href={url} />}
      {page === "blog" && <link rel="alternate" type="application/rss+xml" href={blogUrl + "/rss.xml"} />}
      <meta property="og:title" content={title} />
      {description && <meta property="og:description" content={description} />}
      <meta property="og:url" content={url} />
      <meta property="og:type" content={post ? "article" : "website"} />
      <meta property="og:image" content={main ? image + "?9c26ea13af823459" : image} />
      {main && (
        <>
          <meta property="og:site_name" content="OpenFibu" />
          <meta property="og:locale" content="de_DE" />
          <meta property="og:image:type" content="image/png" />
          <meta property="og:image:width" content="1200" />
          <meta property="og:image:height" content="630" />
          <meta property="og:image:alt" content="OpenFibu. Deine Buchhaltung wird delegierbar." />
        </>
      )}
      {post && <meta property="article:published_time" content={post.date} />}
      {post?.updated && <meta property="article:modified_time" content={post.updated} />}
      {post?.author && (
        <>
          <meta name="author" content={post.author} />
          <meta property="article:author" content={post.author} />
        </>
      )}
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content={title} />
      {description && <meta name="twitter:description" content={description} />}
      <meta name="twitter:image" content={image} />
    </>
  );
}
