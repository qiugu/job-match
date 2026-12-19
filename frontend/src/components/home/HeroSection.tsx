import { useTranslations } from "@/i18n/compat/client";
import { Sparkles, ArrowRight, Play } from "lucide-react";
import AnimatedFeature from "./client/AnimatedFeature";
import GoDashboard from "./GoDashboard";
import GoTryEditor from "./GoTryEditor";
import Image from "@/lib/image";

export default function HeroSection() {
  const t = useTranslations("home");

  return (
    <section className="relative min-h-[90vh] flex flex-col items-center justify-center pt-32 pb-20 overflow-hidden bg-paper">
      {/* 纸面点阵纹理：Paper & Punch 的氛围层，不用 blur 光斑 */}
      <div className="pp-dotgrid" aria-hidden="true" />

      {/* 撞色块：左上橘色小方块 + 右下薄荷绿方块，全屏撞色面积 ≤ 10% */}
      <div className="pointer-events-none absolute left-[6%] top-[22%] hidden h-16 w-16 rotate-6 border-2 border-ink bg-tangerine lg:block" aria-hidden="true" />
      <div className="pointer-events-none absolute right-[8%] bottom-[18%] hidden h-10 w-10 -rotate-3 rounded-full border-2 border-ink bg-mint lg:block" aria-hidden="true" />

      <div className="container relative z-10 mx-auto px-6 text-center max-w-4xl">
        <AnimatedFeature>
          <div className="mb-10 inline-flex items-center gap-2 rounded-full border-2 border-ink bg-butter px-4 py-1.5 text-sm font-semibold text-ink">
            <Sparkles className="w-4 h-4" />
            <span className="tracking-wide">{t("hero.badge")}</span>
          </div>

          <h1 className="font-display text-5xl md:text-7xl font-extrabold tracking-tight leading-[1.05] mb-8 text-ink">
            {t("hero.title")}
          </h1>

          <p className="text-xl md:text-2xl text-ink-2 mb-12 max-w-2xl mx-auto leading-relaxed">
            {t("hero.subtitle")}
          </p>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-5">
            {/* 主 CTA = 游客编辑器（PLAN §2「价值前置」）：未登录直接进 /edit，
                已登录由 /edit 守卫重定向回控制台，登录态行为不变 */}
            <GoTryEditor>
              <button
                type="submit"
                className="pp-btn group h-14 px-10 text-lg"
              >
                {t("hero.cta")}
                <ArrowRight className="w-5 h-5 ml-1 transition-transform group-hover:translate-x-1" />
              </button>
            </GoTryEditor>

            <GoDashboard type="resumes">
              <button
                type="submit"
                className="pp-btn pp-btn--ghost h-14 px-10 text-lg"
              >
                <Play className="w-4 h-4 mr-1 fill-current" />
                {t("hero.secondary")}
              </button>
            </GoDashboard>
          </div>

          {/* 工序台入口（2026-11-27）：首页此前只有游客编辑器 / 简历页两个出口，
              核心的 AI 对话工序台（建议短语、工序单）在首页没有任何入口，
              用户从首页进去根本看不到这次改动。这里补一个轻量三级入口——
              不占主 CTA 位置，明确标注需登录，避免把游客引向登录墙后一脸茫然。 */}
          <GoDashboard type="match">
            <button
              type="submit"
              className="mt-6 inline-flex items-center gap-2 text-sm font-semibold text-ink underline decoration-2 underline-offset-4 transition-colors hover:text-cobalt"
            >
              {t("hero.workbenchCta")}
              <ArrowRight className="w-4 h-4" />
            </button>
          </GoDashboard>
        </AnimatedFeature>

        <AnimatedFeature delay={0.3}>
          <div className="mt-20 relative px-4 sm:px-0">
            {/* 硬偏移阴影相框：产品图是「贴」在纸上的，不是浮在雾里 */}
            <div className="relative rounded-2xl border-2 border-ink bg-ppcard p-2 sm:p-3 shadow-punch">
              {/*
                首屏 LCP 图片：原为单张 2560×1440 / 326KB 的 jpg，手机端也下载全量。
                改为 AVIF → WebP → jpg 三级回退 + 两档宽度（产物由
                scripts/generate-hero-images.mjs 生成）：
                1200w 的 avif 仅 25KB，比原图省约 92%。
                fetchpriority=high 让浏览器把它排在预载队列最前；width/height 保留
                以避免布局抖动（CLS）。
              */}
              <picture>
                <source
                  type="image/avif"
                  sizes="(max-width: 1024px) 100vw, 1200px"
                  srcSet="/web-shot-1200.avif 1200w, /web-shot-1920.avif 1920w"
                />
                <source
                  type="image/webp"
                  sizes="(max-width: 1024px) 100vw, 1200px"
                  srcSet="/web-shot-1200.webp 1200w, /web-shot-1920.webp 1920w"
                />
                <Image
                  src="/web-shot.jpg"
                  alt={t("hero.imageAlt")}
                  width={1200}
                  height={800}
                  className="rounded-xl border border-line"
                  fetchpriority="high"
                  decoding="async"
                  priority
                />
              </picture>
            </div>
          </div>
        </AnimatedFeature>
      </div>
    </section>
  );
}
