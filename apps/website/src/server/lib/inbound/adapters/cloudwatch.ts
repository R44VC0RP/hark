import { httpUrl, isRecord, makeAlert, stableKey, text } from "../text";
import type { InboundAdapter, InboundAlert, InboundRequest, InboundResult } from "../types";

/** The header SNS sets on every delivery; its value is the same as the body's `Type`. */
const MESSAGE_TYPE_HEADER = "x-amz-sns-message-type";

/** The message types SNS sends to an HTTP/HTTPS endpoint. */
const MESSAGE_TYPES: readonly string[] = [
  "SubscriptionConfirmation",
  "Notification",
  "UnsubscribeConfirmation",
];

/** The alarm state's severity: error while alarming, warning for missing data, info when OK. */
function alarmSeverity(state: string | null): InboundAlert["severity"] {
  if (state === "OK") return "info";
  if (state === "INSUFFICIENT_DATA") return "warning";
  return "error";
}

/** The first line of `value`, or null when there is none. */
function firstLine(value: string | null): string | null {
  if (value === null) return null;
  return value.split(/\r?\n/)[0] ?? null;
}

/** The alarm's metric and up to four dimensions, on one line. */
function triggerLine(trigger: unknown): string | null {
  if (!isRecord(trigger)) return null;
  const metric = [text(trigger.Namespace), text(trigger.MetricName)]
    .filter((part): part is string => part !== null)
    .join(" ");
  const dimensions: string[] = [];
  if (Array.isArray(trigger.Dimensions)) {
    for (const dimension of trigger.Dimensions) {
      if (dimensions.length === 4) break;
      if (!isRecord(dimension)) continue;
      const name = text(dimension.name);
      const value = text(dimension.value);
      if (name !== null && value !== null) dimensions.push(`${name}=${value}`);
    }
  }
  const parts = [metric, dimensions.join(", ")].filter((part) => part.length > 0);
  return parts.length > 0 ? parts.join(" ") : null;
}

/** `arn:aws:cloudwatch:<region>:<account>:alarm:<name>`. */
const ALARM_ARN = /^arn:aws:cloudwatch:([^:]+):[^:]+:alarm:(.+)$/;

/** A convenience link to the alarm's console view; null when the ARN is another shape. */
function consoleUrl(arn: string): string | null {
  const match = ALARM_ARN.exec(arn);
  if (match === null) return null;
  const [, region, name] = match;
  if (region === undefined || name === undefined) return null;
  return `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#alarmsV2:alarm/${encodeURIComponent(name)}`;
}

/** The CloudWatch alarm carried by an SNS `Message`, or null when it is not one. */
function alarmMessage(message: string | null): Record<string, unknown> | null {
  if (message === null) return null;
  try {
    const parsed: unknown = JSON.parse(message);
    return isRecord(parsed) && text(parsed.AlarmName) !== null ? parsed : null;
  } catch {
    return null;
  }
}

/** The alert for one CloudWatch alarm state change. */
function alarmAlert(alarm: Record<string, unknown>, name: string): InboundAlert {
  const state = text(alarm.NewStateValue);
  const arn = text(alarm.AlarmArn);
  return makeAlert({
    action: state === "OK" ? "resolve" : "trigger",
    key: arn ?? name,
    title: name,
    fallbackTitle: "CloudWatch alarm",
    body: [
      text(alarm.AlarmDescription),
      text(alarm.NewStateReason),
      triggerLine(alarm.Trigger),
      text(alarm.Region),
    ]
      .filter((line): line is string => line !== null)
      .join("\n"),
    severity: alarmSeverity(state),
    // A convenience link to this alarm's view in the CloudWatch console.
    url: arn === null ? null : consoleUrl(arn),
  });
}

/** One SNS `Notification`, read as a CloudWatch alarm when its `Message` is one. */
function notification(envelope: Record<string, unknown>): InboundResult {
  const message = text(envelope.Message);
  const subject = text(envelope.Subject);
  if (message === null && subject === null) {
    return { kind: "ignored", reason: "The SNS notification was empty." };
  }
  const alarm = alarmMessage(message);
  const alarmName = alarm === null ? null : text(alarm.AlarmName);
  if (alarm !== null && alarmName !== null) {
    return { kind: "alerts", alerts: [alarmAlert(alarm, alarmName)] };
  }
  const title = subject ?? firstLine(message);
  return {
    kind: "alerts",
    alerts: [
      makeAlert({
        action: "trigger",
        key: stableKey(text(envelope.TopicArn) ?? "", title ?? ""),
        title,
        fallbackTitle: "AWS notification",
        body: message,
        severity: "error",
        url: null,
      }),
    ],
  };
}

/** Amazon SNS HTTPS deliveries, which is how CloudWatch alarms reach Hark. */
export const cloudwatch: InboundAdapter = {
  format: "cloudwatch",

  matches(request: InboundRequest): boolean {
    if (typeof request.headers[MESSAGE_TYPE_HEADER] === "string") return true;
    if (!isRecord(request.body)) return false;
    const type = text(request.body.Type);
    return (
      type !== null &&
      MESSAGE_TYPES.includes(type) &&
      (text(request.body.TopicArn)?.startsWith("arn:aws:sns:") ?? false)
    );
  },

  parse(request: InboundRequest): InboundResult {
    const envelope = isRecord(request.body) ? request.body : {};
    const type = text(envelope.Type) ?? text(request.headers[MESSAGE_TYPE_HEADER]);
    switch (type) {
      case "SubscriptionConfirmation": {
        const confirmUrl = httpUrl(envelope.SubscribeURL);
        if (confirmUrl === null) {
          return {
            kind: "ignored",
            reason: "The SNS subscription confirmation had no SubscribeURL.",
          };
        }
        return { kind: "handshake", confirmUrl };
      }
      case "UnsubscribeConfirmation":
        return {
          kind: "ignored",
          reason: "Sidetone does not act on SNS unsubscribe confirmations.",
        };
      case "Notification":
        return notification(envelope);
      default:
        return { kind: "ignored", reason: "The SNS message type was not recognised." };
    }
  },
};
