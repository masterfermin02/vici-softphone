export interface CallStats {
  /** Milliseconds, null until the server reports it. */
  latency: number | null;
  jitter: number;
  /** Percentage of packets lost since the last reading, worst direction. */
  loss: number;
  codec: string;
  level: 'good' | 'fair' | 'poor';
}

type Report = { type: string; kind?: string } & Record<string, unknown>;

export function rate(latency: number | null, jitter: number, loss: number): CallStats['level'] {
  if ((latency ?? 0) > 400 || jitter > 60 || loss > 5) return 'poor';
  if ((latency ?? 0) > 200 || jitter > 30 || loss > 1) return 'fair';
  return 'good';
}

/** Turns WebRTC counters into figures for the last interval. */
export class StatsReader {
  #received = 0;
  #lost = 0;

  read(reports: { forEach(callback: (report: Report) => void): void; get(id: string): Report | undefined }): CallStats {
    let latency: number | null = null;
    let jitter = 0;
    let loss = 0;
    let codec = '';
    reports.forEach((report) => {
      if (report.kind !== 'audio') return;
      if (report.type === 'inbound-rtp') {
        const received = Number(report.packetsReceived ?? 0);
        const lost = Number(report.packetsLost ?? 0);
        const newLost = Math.max(0, lost - this.#lost);
        const total = received - this.#received + newLost;
        if (total > 0) loss = Math.max(loss, (newLost / total) * 100);
        this.#received = received;
        this.#lost = lost;
        jitter = Math.max(jitter, Number(report.jitter ?? 0) * 1000);
        codec = String(reports.get(String(report.codecId))?.mimeType ?? '').replace('audio/', '');
      }
      if (report.type === 'remote-inbound-rtp') {
        if (typeof report.roundTripTime === 'number') latency = report.roundTripTime * 1000;
        loss = Math.max(loss, Number(report.fractionLost ?? 0) * 100);
      }
    });
    return { latency, jitter, loss, codec, level: rate(latency, jitter, loss) };
  }
}
