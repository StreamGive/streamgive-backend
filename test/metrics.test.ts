import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import parsePrometheusTextFormat from 'parse-prometheus-text-format';

vi.mock('../src/routes/ngoApplications.js', () => ({
  ngoApplicationRoutes: async () => {},
}));

import { buildServer } from '../src/server.js';
import {
  recordHttpRequest,
  recordIndexerEventDeadLettered,
  recordIndexerEventIgnored,
  recordIndexerEventProcessed,
  recordIndexerEventsSkipped,
  recordIndexerEventUnknownContract,
  recordIndexerPosition,
  recordNotificationDelivery,
  renderMetrics,
} from '../src/metrics.js';

describe('GET /metrics', () => {
  const originalMetricsToken = process.env.METRICS_TOKEN;

  beforeEach(() => {
    delete process.env.METRICS_TOKEN;
  });

  afterEach(() => {
    if (originalMetricsToken === undefined) {
      delete process.env.METRICS_TOKEN;
    } else {
      process.env.METRICS_TOKEN = originalMetricsToken;
    }
  });

  it('returns Prometheus text with HTTP and indexer metrics', async () => {
    const app = buildServer();

    await app.inject({ method: 'GET', url: '/not-a-route' });
    const response = await app.inject({ method: 'GET', url: '/metrics' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/plain');
    expect(response.body.endsWith('\n')).toBe(true);
    parsePrometheusTextFormat(response.body);
    expect(response.body).toContain('# TYPE streamgive_http_requests_total counter');
    expect(response.body).toContain(
      'streamgive_http_requests_total{method="GET",route="unmatched",status_code="404"}',
    );
    expect(response.body).toContain('# TYPE streamgive_http_request_duration_seconds histogram');
    expect(response.body).toContain('streamgive_http_request_duration_seconds_bucket');
    expect(response.body).toContain('# TYPE streamgive_indexer_lag_ledgers gauge');
    expect(response.body).toContain('streamgive_indexer_checkpoint_ledger 0');
    expect(response.body).toContain('# TYPE process_resident_memory_bytes gauge');
    expect(response.body).toContain('# TYPE nodejs_eventloop_utilization gauge');
    expect(response.body).toContain('# TYPE streamgive_notification_deliveries_total counter');

    await app.close();
  });

  it('increments processed, dead-lettered, skipped, and unknown-contract indexer counters', () => {
    const before = renderMetrics();
    const value = (metrics: string, name: string) =>
      Number(metrics.match(new RegExp(`^${name} (\\d+)$`, 'm'))?.[1]);

    recordIndexerEventProcessed();
    recordIndexerEventDeadLettered();
    recordIndexerEventsSkipped();
    recordIndexerEventUnknownContract();

    const after = renderMetrics();
    expect(value(after, 'streamgive_indexer_events_processed_total')).toBe(
      value(before, 'streamgive_indexer_events_processed_total') + 1,
    );
    expect(value(after, 'streamgive_indexer_events_dead_lettered_total')).toBe(
      value(before, 'streamgive_indexer_events_dead_lettered_total') + 1,
    );
    expect(value(after, 'streamgive_indexer_events_skipped_total')).toBe(
      value(before, 'streamgive_indexer_events_skipped_total') + 1,
    );
    expect(value(after, 'streamgive_indexer_events_unknown_contract_total')).toBe(
      value(before, 'streamgive_indexer_events_unknown_contract_total') + 1,
    );
  });

  it('counts ignored indexer events per topic label', () => {
    const value = (metrics: string, topic: string) =>
      Number(
        metrics.match(
          new RegExp(`^streamgive_indexer_events_ignored_total\\{topic="${topic}"\\} (\\d+)$`, 'm'),
        )?.[1] ?? 0,
      );
    const before = renderMetrics();

    recordIndexerEventIgnored('metric_topic_a');
    recordIndexerEventIgnored('metric_topic_a');
    recordIndexerEventIgnored('metric_topic_b');

    const after = renderMetrics();
    expect(after).toContain('# TYPE streamgive_indexer_events_ignored_total counter');
    expect(value(after, 'metric_topic_a')).toBe(value(before, 'metric_topic_a') + 2);
    expect(value(after, 'metric_topic_b')).toBe(value(before, 'metric_topic_b') + 1);
  });

  it('records checkpoint, latest ledger, and non-negative lag across positions', () => {
    const value = (metrics: string, name: string) =>
      Number(metrics.match(new RegExp(`^${name} (\\d+)$`, 'm'))?.[1]);

    recordIndexerPosition(100, 125);
    const lagging = renderMetrics();
    expect(value(lagging, 'streamgive_indexer_checkpoint_ledger')).toBe(100);
    expect(value(lagging, 'streamgive_indexer_latest_ledger')).toBe(125);
    expect(value(lagging, 'streamgive_indexer_lag_ledgers')).toBe(25);

    recordIndexerPosition(140, 125);
    const caughtUp = renderMetrics();
    expect(value(caughtUp, 'streamgive_indexer_checkpoint_ledger')).toBe(140);
    expect(value(caughtUp, 'streamgive_indexer_latest_ledger')).toBe(125);
    expect(value(caughtUp, 'streamgive_indexer_lag_ledgers')).toBe(0);

    recordIndexerPosition(0, 0);
  });

  it('records notification delivery success and failure series separately', () => {
    const before = renderMetrics();
    const deliveryValue = (metrics: string, outcome: 'success' | 'failure') =>
      Number(
        metrics.match(
          new RegExp(
            `^streamgive_notification_deliveries_total\\{outcome="${outcome}"\\} (\\d+)$`,
            'm',
          ),
        )?.[1],
      );

    recordNotificationDelivery('success');
    recordNotificationDelivery('success');
    recordNotificationDelivery('failure');

    const after = renderMetrics();
    expect(deliveryValue(after, 'success')).toBe(deliveryValue(before, 'success') + 2);
    expect(deliveryValue(after, 'failure')).toBe(deliveryValue(before, 'failure') + 1);
  });

  it('requires the configured bearer token on /metrics', async () => {
    process.env.METRICS_TOKEN = 'metrics-secret';
    const app = buildServer();

    const missing = await app.inject({ method: 'GET', url: '/metrics' });
    expect(missing.statusCode).toBe(401);
    expect(missing.json()).toEqual({ error: 'unauthorized' });
    expect(missing.headers['www-authenticate']).toContain('Bearer');

    const wrong = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer not-the-secret' },
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual({ error: 'unauthorized' });

    const correct = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer metrics-secret' },
    });
    expect(correct.statusCode).toBe(200);
    expect(correct.headers['content-type']).toContain('text/plain');
    expect(correct.body).toContain('# TYPE streamgive_http_requests_total counter');

    await app.close();
  });

  it('records HTTP request counters and cumulative duration buckets', () => {
    recordHttpRequest('POST', '/v1/test-record-http', 201, 0.008);
    recordHttpRequest('POST', '/v1/test-record-http', 201, 0.3);

    const rendered = renderMetrics();
    const labelSet = 'method="POST",route="/v1/test-record-http",status_code="201"';

    expect(rendered).toContain(`streamgive_http_requests_total{${labelSet}} 2`);
    expect(rendered).toContain(`streamgive_http_request_duration_seconds_count{${labelSet}} 2`);
    expect(rendered).toContain(`streamgive_http_request_duration_seconds_sum{${labelSet}} 0.308`);
    expect(rendered).toContain(
      `streamgive_http_request_duration_seconds_bucket{${labelSet},le="0.005"} 0`,
    );
    expect(rendered).toContain(
      `streamgive_http_request_duration_seconds_bucket{${labelSet},le="0.01"} 1`,
    );
    expect(rendered).toContain(
      `streamgive_http_request_duration_seconds_bucket{${labelSet},le="0.25"} 1`,
    );
    expect(rendered).toContain(
      `streamgive_http_request_duration_seconds_bucket{${labelSet},le="0.5"} 2`,
    );
    expect(rendered).toContain(
      `streamgive_http_request_duration_seconds_bucket{${labelSet},le="+Inf"} 2`,
    );
  });
});
