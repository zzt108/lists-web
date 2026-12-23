---
---
// GitHub Pages (Jekyll) fills this file in on every publish; the two lines above ask it to.
// Any other server sends it as it is, which is no valid script: the page then shows "Version dev".
/** Number of the last pull request; raise it by hand in each one. */
export const pr = 5;
export const commit = "{{ site.github.build_revision }}";
export const builtAt = "{{ site.time | date_to_xmlschema }}";
