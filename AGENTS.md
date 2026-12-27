---
name: frontend-design
description: Create distinctive, production-grade frontend interfaces with high design quality. Use this skill when the user asks to build web components, pages, artifacts, posters, or applications (examples include websites, landing pages, dashboards, React components, HTML/CSS layouts, or when styling/beautifying any web UI). Generates creative, polished code and UI design that avoids generic AI aesthetics.
license: Complete terms in LICENSE.txt
---

This skill guides creation of distinctive, production-grade frontend interfaces that avoid generic "AI slop" aesthetics. Implement real working code with exceptional attention to aesthetic details and creative choices.

The user provides frontend requirements: a component, page, application, or interface to build. They may include context about the purpose, audience, or technical constraints.

## Design Thinking

Before coding, understand the context and commit to a BOLD aesthetic direction:
- **Purpose**: What problem does this interface solve? Who uses it?
- **Tone**: Pick an extreme: brutally minimal, maximalist chaos, retro-futuristic, organic/natural, luxury/refined, playful/toy-like, editorial/magazine, brutalist/raw, art deco/geometric, soft/pastel, industrial/utilitarian, etc. There are so many flavors to choose from. Use these for inspiration but design one that is true to the aesthetic direction.
- **Constraints**: Technical requirements (framework, performance, accessibility).
- **Differentiation**: What makes this UNFORGETTABLE? What's the one thing someone will remember?

**CRITICAL**: Choose a clear conceptual direction and execute it with precision. Bold maximalism and refined minimalism both work - the key is intentionality, not intensity.

Then implement working code (HTML/CSS/JS, React, Vue, etc.) that is:
- Production-grade and functional
- Visually striking and memorable
- Cohesive with a clear aesthetic point-of-view
- Meticulously refined in every detail

## Frontend Aesthetics Guidelines

Focus on:
- **Typography**: Choose fonts that are beautiful, unique, and interesting. Avoid generic fonts like Arial and Inter; opt instead for distinctive choices that elevate the frontend's aesthetics; unexpected, characterful font choices. Pair a distinctive display font with a refined body font.
- **Color & Theme**: Commit to a cohesive aesthetic. Use CSS variables for consistency. Dominant colors with sharp accents outperform timid, evenly-distributed palettes.
- **Motion**: Use animations for effects and micro-interactions. Prioritize CSS-only solutions for HTML. Use Motion library for React when available. Focus on high-impact moments: one well-orchestrated page load with staggered reveals (animation-delay) creates more delight than scattered micro-interactions. Use scroll-triggering and hover states that surprise.
- **Spatial Composition**: Unexpected layouts. Asymmetry. Overlap. Diagonal flow. Grid-breaking elements. Generous negative space OR controlled density.
- **Backgrounds & Visual Details**: Create atmosphere and depth rather than defaulting to solid colors. Add contextual effects and textures that match the overall aesthetic. Apply creative forms like gradient meshes, noise textures, geometric patterns, layered transparencies, dramatic shadows, decorative borders, custom cursors, and grain overlays.

NEVER use generic AI-generated aesthetics like overused font families (Inter, Roboto, Arial, system fonts), cliched color schemes (particularly purple gradients on white backgrounds), predictable layouts and component patterns, and cookie-cutter design that lacks context-specific character.

Interpret creatively and make unexpected choices that feel genuinely designed for the context. No design should be the same. Vary between light and dark themes, different fonts, different aesthetics. NEVER converge on common choices (Space Grotesk, for example) across generations.

**IMPORTANT**: Match implementation complexity to the aesthetic vision. Maximalist designs need elaborate code with extensive animations and effects. Minimalist or refined designs need restraint, precision, and careful attention to spacing, typography, and subtle details. Elegance comes from executing the vision well.

Remember: Codex is capable of extraordinary creative work. Don't hold back, show what can truly be created when thinking outside the box and committing fully to a distinctive vision.

## Mandatory reviewer bots for UI and app changes

Reviewer bots are required on every frontend/UI change (layout, CSS, components, responsive behavior, navigation, search, settings, media feeds, or visual redesign) before the work is reported as done or pushed. Set up and run at least two independent reviewer bots from different model providers (for example a DeepSeek reviewer and a Mistral reviewer via delegate_task). If no reviewer bots are available, stop and tell the user instead of skipping the review.

Each reviewer bot is read-only and must independently do all of the following:

1. Inspect the full diff and affected components, CSS, and backend code for concrete defects with file/line references and reproduction details.
2. Build and run the existing checks (`npm run build`, `npm test`) and report the results.
3. Exercise the real app in a browser (Playwright against local `vite preview` or the live deployment), not just static CSS inspection. Click the actual controls for every affected flow, including at minimum:
   - desktop and mobile widths (320/360/390, 900, 901, wide desktop), checking clipping, overlap, header/panel/sidebar/drawer stacking, scroll and touch targets;
   - mobile search: tap the bottom-nav Search item, type a query into the visible search field, submit it, and verify results or an explicit error render (do not count hidden DOM inputs or direct URL navigation);
   - settings toggles: open the panel from both the topbar and mobile bottom nav, toggle every affected option, and verify the page changes (for example, Media feed mode must produce the media/shorts feed on Trending/Home, subreddit, and user pages, not silently do nothing);
   - route changes close overlays as expected and no existing feature or route was removed.
4. Report every finding, including cosmetic and functional issues. Do not return PASS until the reported user symptom and all affected flows have been exercised in a browser and confirmed fixed.

The parent agent must also run functional browser smoke checks for the affected flows before claiming a fix is complete and must state exactly which flows were tested. A passing build, unit tests, or layout-only measurements are not a substitute for end-to-end browser testing of the reported feature.
