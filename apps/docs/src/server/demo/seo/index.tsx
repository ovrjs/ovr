import * as seoContent from "@/server/demo/seo/index.md";
import { Layout } from "@/ui/layout";
import { Meta } from "@/ui/meta";
import * as ovr from "ovr";

export const seo = ovr.Route.get("/demo/seo").use(() => {
	return (
		<Layout head={<Meta {...seoContent.frontmatter} />}>
			<h1>{seoContent.frontmatter.title}</h1>
			{ovr.Render.raw({
				markup: seoContent.html,
				markdown: seoContent.article.trim(),
			})}
		</Layout>
	);
});
