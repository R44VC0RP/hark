import { isRecord } from "../text";
import type { InboundAdapter } from "../types";
import { firstAlert, firstUrl, isGrafana, makeGroupAlert, toAlertGroup } from "./alertmanager";

/** Grafana's Test button sends one alert labelled `TestAlert`. */
function isTest(alerts: unknown[]): boolean {
  return (
    alerts.length > 0 &&
    alerts.every(
      (alert) =>
        isRecord(alert) && isRecord(alert.labels) && alert.labels.alertname === "TestAlert",
    )
  );
}

export const grafana: InboundAdapter = {
  format: "grafana",
  matches(request) {
    return toAlertGroup(request.body) !== null && isGrafana(request);
  },
  parse(request) {
    const group = toAlertGroup(request.body);
    if (group === null) return { kind: "ignored", reason: "The request is not a group of alerts." };
    const alert = firstAlert(group);
    const url = firstUrl(
      alert.panelURL,
      alert.dashboardURL,
      alert.generatorURL,
      group.payload.externalURL,
    );
    return {
      kind: "alerts",
      alerts: [
        makeGroupAlert(group, { fallbackTitle: "Grafana alert", test: isTest(group.alerts), url }),
      ],
    };
  },
};
