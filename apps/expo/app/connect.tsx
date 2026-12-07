import type { EventDto } from "@hark/contracts";
import { Stack } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Linking,
  Share,
  StyleSheet,
  View,
} from "react-native";
import { api } from "../src/lib/api";
import { formatClock } from "../src/lib/dates";
import { haptic } from "../src/lib/haptics";
import { deviceNoun } from "../src/lib/layout";
import { backOr } from "../src/lib/navigation";
import { ErrorState, isNetworkError, LoadingState } from "../src/ui/empty-state";
import { ActionRow, Cell, List, Row, Section } from "../src/ui/list";
import { Text } from "../src/ui/text";
import { colors, metrics, palette, radius, space } from "../src/ui/tokens";

const DOCS_URL = "https://sidetone.page/docs";
/** The sender name notifications show until a webhook sends its own `title`. */
const SERVICE_TITLE = "Webhook";
/** How often the sheet looks for the first delivery while it waits. */
const POLL_MS = 3000;
const TILE = 64;

interface Ready {
  id: string;
  webhookUrl: string;
}

type LoadState = "loading" | "ready" | "network" | "failed";

/** Straight quotes: it is a command to paste into a terminal. */
function curlCommand(url: string): string {
  return `curl -X POST '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"body": "Hello from my terminal"}'`;
}

/**
 * Connect a Service: the webhook URL of a service and a command that uses
 * it, in the app, so a new developer gets from the empty Inbox to a real
 * notification without leaving for the website. It reuses a service the
 * account already has (with a URL the server can show) instead of asking;
 * otherwise "Create Webhook URL" makes one. While it is open it watches for
 * the first delivery and says when it arrived.
 */
export default function ConnectServiceSheet() {
  const openedAt = useRef(Date.now());
  const [load, setLoad] = useState<LoadState>("loading");
  const [service, setService] = useState<Ready | null>(null);
  const creatingRef = useRef(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [received, setReceived] = useState<EventDto | null>(null);

  const read = useCallback(async () => {
    setLoad("loading");
    try {
      const { services } = await api.listServices();
      const usable = services.find((item) => item.webhookUrl);
      if (usable?.webhookUrl) setService({ id: usable.id, webhookUrl: usable.webhookUrl });
      setLoad("ready");
    } catch (cause) {
      setLoad(isNetworkError(cause) ? "network" : "failed");
    }
  }, []);

  useEffect(() => {
    void read();
  }, [read]);

  // Proof: the first delivery to this service after the sheet opened.
  useEffect(() => {
    if (!service || received) return;
    let current = true;
    const check = async () => {
      const result = await api.listEvents(10).catch(() => null);
      const hit = result?.events.find(
        (event) =>
          event.serviceId === service.id &&
          Date.parse(event.createdAt) >= openedAt.current - POLL_MS,
      );
      if (hit && current) {
        setReceived(hit);
        haptic.success();
        AccessibilityInfo.announceForAccessibility(
          `Received. “${hit.body}” arrived at ${formatClock(hit.createdAt)}.`,
        );
      }
    };
    void check();
    const timer = setInterval(() => void check(), POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [service, received]);

  const create = async () => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setCreateError(null);
    try {
      const created = await api.createService(SERVICE_TITLE);
      setService({ id: created.service.id, webhookUrl: created.webhookUrl });
      haptic.success();
    } catch (cause) {
      haptic.error();
      setCreateError(cause instanceof Error ? cause.message : "Couldn’t create a webhook URL.");
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  return (
    <>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          accessibilityLabel="Close"
          icon="xmark"
          onPress={() => backOr("/inbox")}
        />
      </Stack.Toolbar>
      <List reading>
        {load === "loading" ? (
          <LoadingState />
        ) : load !== "ready" ? (
          <ErrorState
            network={load === "network"}
            onRetry={() => void read()}
            title="Couldn’t Load Your Services"
          />
        ) : (
          <>
            <View style={styles.hero}>
              <View style={styles.tile}>
                <SymbolView
                  accessibilityElementsHidden
                  name="antenna.radiowaves.left.and.right"
                  size={30}
                  tintColor={colors.accent}
                />
              </View>
              <Text accessibilityRole="header" align="center" variant="title1">
                Connect a Service
              </Text>
              <Text align="center" color="secondaryLabel" variant="body">
                {`Anything that can send an HTTP request can notify this ${deviceNoun}: CI, scripts, agents and monitoring.`}
              </Text>
            </View>
            {service ? (
              <>
                {/* The proof first, where it is seen without scrolling. */}
                <Section>
                  {received ? (
                    <Row
                      subtitle={`“${received.body}” arrived at ${formatClock(received.createdAt)}.`}
                      symbol="checkmark.circle.fill"
                      symbolColor="accent"
                      title="Received"
                      titleVariant="headline"
                    />
                  ) : (
                    <Row
                      leading={<ActivityIndicator />}
                      subtitle="Run the command below. It shows up here and as a notification."
                      subtitleLines={3}
                      title="Waiting for a Webhook"
                      titleVariant="headline"
                    />
                  )}
                </Section>
                <Section footer="Run it in any terminal." title="Try It">
                  <Cell>
                    <Text selectable style={styles.code} variant="footnote">
                      {curlCommand(service.webhookUrl)}
                    </Text>
                  </Cell>
                  <ActionRow
                    onPress={() => void Share.share({ message: curlCommand(service.webhookUrl) })}
                    symbol="square.and.arrow.up"
                    title="Share Command…"
                  />
                </Section>
                <Section
                  footer="Keep it secret: anyone with it can notify you."
                  title="Your Webhook URL"
                >
                  <Cell>
                    <Text selectable style={styles.code} variant="footnote">
                      {service.webhookUrl}
                    </Text>
                  </Cell>
                  <ActionRow
                    onPress={() => void Share.share({ message: service.webhookUrl })}
                    symbol="square.and.arrow.up"
                    title="Share URL…"
                  />
                </Section>
              </>
            ) : (
              <Section footer={createError ?? undefined}>
                <Row
                  subtitle="Sidetone makes a private URL for you. Anyone with it can notify you, so keep it secret."
                  subtitleLines={3}
                  symbol="lock"
                  title="Your Own Webhook URL"
                />
              </Section>
            )}
            <Section>
              <ActionRow
                onPress={() => void Linking.openURL(DOCS_URL).catch(() => {})}
                symbol="book"
                title="Read the Docs"
                trailingSymbol="arrow.up.forward.app"
              />
            </Section>
          </>
        )}
      </List>
      {load === "ready" ? (
        <Stack.Toolbar placement="bottom">
          <Stack.Toolbar.Spacer />
          {service ? (
            <Stack.Toolbar.Button
              onPress={() => backOr("/inbox")}
              tintColor={palette.accent}
              variant="prominent"
            >
              Done
            </Stack.Toolbar.Button>
          ) : (
            <Stack.Toolbar.Button
              disabled={creating}
              onPress={() => void create()}
              tintColor={palette.accent}
              variant="prominent"
            >
              {creating ? "Creating…" : "Create Webhook URL"}
            </Stack.Toolbar.Button>
          )}
          <Stack.Toolbar.Spacer />
        </Stack.Toolbar>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  hero: {
    alignItems: "center",
    gap: space.s,
    marginTop: space.l,
    paddingHorizontal: metrics.rowPaddingHorizontal,
  },
  tile: {
    width: TILE,
    height: TILE,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: space.xxs,
    borderRadius: radius.inner(10),
    borderCurve: "continuous",
    backgroundColor: colors.cell,
  },
  code: {
    flex: 1,
    paddingVertical: space.xs,
    fontFamily: "Menlo",
    fontSize: 13,
    lineHeight: 18,
  },
});
