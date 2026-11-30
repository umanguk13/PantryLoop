// Fixture, not compiled.
// i18n-used: demo.dynamicA
@Component({
  selector: "x-page",
  template: `<p>{{ t("demo.nested.inner") }}</p>
    <span>{{ "demo.pipeKey" | transloco }}</span>`,
})
export class PageComponent {
  load() {
    this.transloco.translate("demo.title");
    this.transloco.selectTranslate("scoped", {}, { scope: "demo" });
  }
}
