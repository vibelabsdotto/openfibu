declare module "virtual:posts" {
  const posts: Awaited<ReturnType<typeof import("../scripts/posts").readPosts>>;
  export default posts;
}
