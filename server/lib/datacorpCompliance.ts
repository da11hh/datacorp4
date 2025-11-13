import { hashCPF, encryptCPF, validateCPF, normalizeCPF } from "./crypto";
import { consultarProcessosJudiciaisComRetry, type BigdatacorpProcessesResponse } from "./bigdatacorpClient";
import { storage } from "../storage";
import type { InsertDatacorpCheck, ComplianceStatus } from "@shared/schema";

export interface ComplianceCheckOptions {
  tenantId: string;
  leadId?: string;
  submissionId?: string;
  createdBy?: string;
  cacheExpirationDays?: number;
}

export interface ComplianceCheckResult {
  checkId: string;
  status: ComplianceStatus;
  riskScore: number;
  fromCache: boolean;
  totalLawsuits: number;
  asAuthor: number;
  asDefendant: number;
  firstLawsuitDate?: string;
  lastLawsuitDate?: string;
  payload: any;
  consultedAt: Date;
  expiresAt: Date;
}

export interface RiskAnalysis {
  status: ComplianceStatus;
  riskScore: number;
  rejectionReason?: string;
}

export function analyzeRisk(response: BigdatacorpProcessesResponse): RiskAnalysis {
  const processData = response.Result?.[0]?.Processes;
  
  if (!processData) {
    throw new Error("Dados de processos não encontrados na resposta da API");
  }
  
  const { TotalLawsuits, TotalLawsuitsAsDefendant, TotalLawsuitsAsAuthor } = processData;

  let riskScore = 0;
  let status: ComplianceStatus = "approved";
  let rejectionReason: string | undefined;

  if (TotalLawsuits === 0) {
    return {
      status: "approved",
      riskScore: 0,
    };
  }

  riskScore += TotalLawsuits * 0.5;
  riskScore += TotalLawsuitsAsDefendant * 2.0;
  riskScore += TotalLawsuitsAsAuthor * 0.3;

  const lawsuits = processData.Lawsuits || [];
  const activeLawsuits = lawsuits.filter(l => 
    l.Status && 
    !l.Status.toLowerCase().includes("arquivado") && 
    !l.Status.toLowerCase().includes("baixado") &&
    !l.Status.toLowerCase().includes("encerrado")
  );
  riskScore += activeLawsuits.length * 1.5;

  const criminalLawsuits = lawsuits.filter(l => 
    l.CourtType?.toLowerCase().includes("criminal")
  );
  riskScore += criminalLawsuits.length * 3.0;

  const laborLawsuits = lawsuits.filter(l => 
    l.CourtType?.toLowerCase().includes("trabalhista")
  );
  riskScore += laborLawsuits.length * 1.0;

  riskScore = Math.min(riskScore, 10);

  if (criminalLawsuits.length >= 3) {
    status = "rejected";
    rejectionReason = "3 ou mais processos criminais identificados";
  } else if (riskScore >= 8.0) {
    status = "rejected";
    rejectionReason = `Score de risco muito alto: ${riskScore.toFixed(2)}`;
  } else if (riskScore >= 5.0 || activeLawsuits.length >= 5) {
    status = "manual_review";
    rejectionReason = `Requer análise manual - Score: ${riskScore.toFixed(2)}, Processos ativos: ${activeLawsuits.length}`;
  } else if (riskScore >= 3.0) {
    status = "manual_review";
    rejectionReason = `Score de risco moderado: ${riskScore.toFixed(2)}`;
  } else {
    status = "approved";
  }

  return {
    status,
    riskScore: parseFloat(riskScore.toFixed(2)),
    rejectionReason,
  };
}

export async function checkCompliance(
  cpf: string,
  options: ComplianceCheckOptions
): Promise<ComplianceCheckResult> {
  const normalizedCPF = normalizeCPF(cpf);
  
  if (!validateCPF(normalizedCPF)) {
    throw new Error("CPF inválido. Verifique os dígitos verificadores.");
  }

  const cpfHash = hashCPF(normalizedCPF);
  const cpfEncrypted = encryptCPF(normalizedCPF);
  const { tenantId, leadId, submissionId, createdBy, cacheExpirationDays = 30 } = options;

  const cachedCheck = await storage.getCachedCheck(cpfHash, tenantId);

  if (cachedCheck) {
    await storage.createAuditLog({
      checkId: cachedCheck.id,
      tenantId,
      action: "view",
      userId: createdBy,
    });

    const cachedProcessData = (cachedCheck.payload as any)?.Result?.[0]?.Processes || {};
    
    return {
      checkId: cachedCheck.id,
      status: cachedCheck.status,
      riskScore: parseFloat(cachedCheck.riskScore || "0"),
      fromCache: true,
      totalLawsuits: cachedProcessData.TotalLawsuits || 0,
      asAuthor: cachedProcessData.TotalLawsuitsAsAuthor || 0,
      asDefendant: cachedProcessData.TotalLawsuitsAsDefendant || 0,
      firstLawsuitDate: cachedProcessData.FirstLawsuitDate,
      lastLawsuitDate: cachedProcessData.LastLawsuitDate,
      payload: cachedCheck.payload,
      consultedAt: new Date(cachedCheck.consultedAt),
      expiresAt: new Date(cachedCheck.expiresAt),
    };
  }

  const apiResponse = await consultarProcessosJudiciaisComRetry(normalizedCPF);

  const riskAnalysis = analyzeRisk(apiResponse);

  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + cacheExpirationDays);

  const checkData: InsertDatacorpCheck = {
    cpfHash,
    cpfEncrypted,
    tenantId,
    leadId,
    submissionId,
    status: riskAnalysis.status,
    riskScore: riskAnalysis.riskScore.toString(),
    payload: apiResponse as any,
    expiresAt,
    source: "bigdatacorp_v1",
    apiCost: "0.07",
    createdBy,
  };

  const newCheck = await storage.createCheck(checkData);

  await storage.createAuditLog({
    checkId: newCheck.id,
    tenantId,
    action: "check",
    userId: createdBy,
  });

  const processData = apiResponse.Result[0].Processes;
  
  return {
    checkId: newCheck.id,
    status: riskAnalysis.status,
    riskScore: riskAnalysis.riskScore,
    fromCache: false,
    totalLawsuits: processData.TotalLawsuits,
    asAuthor: processData.TotalLawsuitsAsAuthor,
    asDefendant: processData.TotalLawsuitsAsDefendant,
    firstLawsuitDate: processData.FirstLawsuitDate,
    lastLawsuitDate: processData.LastLawsuitDate,
    payload: apiResponse,
    consultedAt: new Date(newCheck.consultedAt),
    expiresAt: new Date(newCheck.expiresAt),
  };
}

export async function reprocessCheck(checkId: string, tenantId: string, userId?: string): Promise<ComplianceCheckResult> {
  const existingCheck = await storage.getCheckById(checkId);
  
  if (!existingCheck) {
    throw new Error("Check não encontrado");
  }

  if (existingCheck.tenantId !== tenantId) {
    throw new Error("Acesso negado: Check pertence a outro tenant");
  }

  const riskAnalysis = analyzeRisk(existingCheck.payload as BigdatacorpProcessesResponse);

  await storage.createAuditLog({
    checkId,
    tenantId,
    action: "reprocess",
    userId,
  });

  const reprocessProcessData = (existingCheck.payload as any)?.Result?.[0]?.Processes || {};
  
  return {
    checkId: existingCheck.id,
    status: riskAnalysis.status,
    riskScore: riskAnalysis.riskScore,
    fromCache: true,
    totalLawsuits: reprocessProcessData.TotalLawsuits || 0,
    asAuthor: reprocessProcessData.TotalLawsuitsAsAuthor || 0,
    asDefendant: reprocessProcessData.TotalLawsuitsAsDefendant || 0,
    firstLawsuitDate: reprocessProcessData.FirstLawsuitDate,
    lastLawsuitDate: reprocessProcessData.LastLawsuitDate,
    payload: existingCheck.payload,
    consultedAt: new Date(existingCheck.consultedAt),
    expiresAt: new Date(existingCheck.expiresAt),
  };
}
