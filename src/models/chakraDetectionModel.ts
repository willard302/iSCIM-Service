import { query, toIsoString, type Queryable } from "../database/db.js";
import type { ChakraDetectionResult, EnergyChartDetectionRecord, EnergyChartId } from "../types/chakraDetection.js";

type DetectionAnalysis = Omit<ChakraDetectionResult, "id" | "subjectId" | "completedAt">;

interface ChakraDetectionRow {
  id: string;
  subject_id: string;
  result: DetectionAnalysis;
  completed_at: Date;
}

interface EnergyDetectionRow {
  id: string;
  subject_id: string;
  chart_id: EnergyChartId;
  analysis: null;
  completed_at: Date;
}

export const chakraDetectionModel = {
  /** 擁有者對單一檢測對象的紀錄，新到舊 */
  async findBySubject(accountId: string, subjectId: string, tx: Queryable = { query }): Promise<ChakraDetectionResult[]> {
    const { rows } = await tx.query<ChakraDetectionRow>(
      `SELECT id, subject_id, result, completed_at FROM chakra_detections
       WHERE account_id = $1 AND subject_id = $2 ORDER BY completed_at DESC, id`,
      [accountId, subjectId],
    );
    return rows.map(row => ({
      ...row.result,
      id: row.id,
      subjectId: row.subject_id,
      completedAt: toIsoString(row.completed_at),
    }));
  },

  async insert(tx: Queryable, accountId: string, record: ChakraDetectionResult) {
    const { id, subjectId, completedAt, ...result } = record;
    await tx.query(
      "INSERT INTO chakra_detections (id, account_id, subject_id, result, completed_at) VALUES ($1, $2, $3, $4, $5)",
      [id, accountId, subjectId, JSON.stringify(result), completedAt],
    );
  },
};

export const chakraEnergyDetectionModel = {
  async findBySubject(accountId: string, subjectId: string, tx: Queryable = { query }): Promise<EnergyChartDetectionRecord[]> {
    const { rows } = await tx.query<EnergyDetectionRow>(
      `SELECT id, subject_id, chart_id, analysis, completed_at FROM chakra_energy_detections
       WHERE account_id = $1 AND subject_id = $2 ORDER BY completed_at DESC, id`,
      [accountId, subjectId],
    );
    return rows.map(row => ({
      id: row.id,
      subjectId: row.subject_id,
      chartId: row.chart_id,
      completedAt: toIsoString(row.completed_at),
      analysis: row.analysis,
    }));
  },

  async insert(tx: Queryable, accountId: string, record: EnergyChartDetectionRecord) {
    await tx.query(
      `INSERT INTO chakra_energy_detections (id, account_id, subject_id, chart_id, analysis, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [record.id, accountId, record.subjectId, record.chartId, JSON.stringify(record.analysis), record.completedAt],
    );
  },
};
