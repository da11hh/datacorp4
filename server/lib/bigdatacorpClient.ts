import axios, { AxiosError } from "axios";

const BIGDATACORP_API_URL = process.env.BIGDATACORP_API_URL || "https://plataforma.bigdatacorp.com.br/pessoas";
const CHAVE_TOKEN = process.env.CHAVE_TOKEN;
const TOKEN_ID = process.env.TOKEN_ID;

class RateLimiter {
  private tokens: number;
  private lastRefill: number;
  private readonly maxTokens: number;
  private readonly refillRate: number;

  constructor(requestsPerSecond: number = 2) {
    this.maxTokens = requestsPerSecond;
    this.tokens = requestsPerSecond;
    this.refillRate = requestsPerSecond;
    this.lastRefill = Date.now();
  }

  private refillTokens(): void {
    const now = Date.now();
    const timePassed = (now - this.lastRefill) / 1000;
    const tokensToAdd = timePassed * this.refillRate;
    
    this.tokens = Math.min(this.maxTokens, this.tokens + tokensToAdd);
    this.lastRefill = now;
  }

  async acquire(): Promise<void> {
    this.refillTokens();

    if (this.tokens >= 1) {
      this.tokens -= 1;
      return;
    }

    const waitTime = ((1 - this.tokens) / this.refillRate) * 1000;
    await new Promise(resolve => setTimeout(resolve, waitTime));
    
    this.refillTokens();
    this.tokens -= 1;
  }
}

const rateLimiter = new RateLimiter(2);

export interface BigdatacorpProcessesRequest {
  Datasets: string;
  q: string;
  returnupdates?: boolean;
  applyFiltersToStats?: boolean;
  returncvmprocesses?: boolean;
  updateslimit?: number;
}

export interface BigdatacorpParty {
  Name?: string;
  Document?: string;
  Type?: string;
  Polarity?: string;
  OAB?: string;
  OABState?: string;
}

export interface BigdatacorpUpdate {
  Date?: string;
  Description?: string;
  Content?: string;
  PublicationDate?: string;
  CaptureDate?: string;
}

export interface BigdatacorpDecision {
  Date?: string;
  Content?: string;
  Description?: string;
}

export interface BigdatacorpPetition {
  Date?: string;
  Content?: string;
  Type?: string;
}

export interface BigdatacorpLawsuit {
  Number?: string;
  ProcessNumber?: string;
  Court?: string;
  CourtName?: string;
  CourtType?: string;
  CourtLevel?: number;
  CourtDistrict?: string;
  CourtSection?: string;
  State?: string;
  Status?: string;
  Value?: number;
  Type?: string;
  Class?: string;
  Area?: string;
  Instance?: string;
  Judge?: string;
  JudgingBody?: string;
  CaptureDate?: string;
  CloseDate?: string;
  LastMovementDate?: string;
  LastUpdate?: string;
  NoticeDate?: string;
  PublicationDate?: string;
  RedistributionDate?: string;
  ResJudicataDate?: string;
  Subject?: string;
  MainSubject?: string;
  SubjectCodes?: string[];
  InferredCNJSubjectName?: string;
  InferredBroadCNJSubjectName?: string;
  InferredCNJProcedureTypeName?: string;
  LawSuitAge?: number;
  NumberOfParties?: number;
  NumberOfUpdates?: number;
  NumberOfPages?: number;
  NumberOfVolumes?: number;
  AverageNumberOfUpdatesPerMonth?: number;
  Parties?: BigdatacorpParty[];
  Updates?: BigdatacorpUpdate[];
  Decisions?: BigdatacorpDecision[];
  Petitions?: BigdatacorpPetition[];
}

export interface BigdatacorpProcessesResponse {
  Result: Array<{
    MatchKeys: string;
    Processes: {
      Lawsuits: BigdatacorpLawsuit[];
      TotalLawsuits: number;
      TotalLawsuitsAsAuthor: number;
      TotalLawsuitsAsDefendant: number;
      TotalLawsuitsAsOther: number;
      FirstLawsuitDate?: string;
      LastLawsuitDate?: string;
      Last30DaysLawsuits?: number;
      Last90DaysLawsuits?: number;
      Last180DaysLawsuits?: number;
      Last365DaysLawsuits?: number;
    };
  }>;
  QueryId: string;
  ElapsedMilliseconds: number;
  QueryDate: string;
  Evidences?: any;
  Status: {
    processes: Array<{
      Code: number;
      Message: string;
    }>;
  };
}

function log(message: string, data?: any) {
  const timestamp = new Date().toISOString();
  console.log(`${timestamp} [bigdatacorp]`, message, data || "");
}

export async function consultarProcessosJudiciais(
  cpf: string,
  options: {
    returnupdates?: boolean;
    updateslimit?: number;
  } = {}
): Promise<BigdatacorpProcessesResponse> {
  if (!CHAVE_TOKEN || !TOKEN_ID) {
    throw new Error("CHAVE_TOKEN ou TOKEN_ID não configurado. Configure ambos nas secrets do Replit.");
  }

  const requestPayload: BigdatacorpProcessesRequest = {
    Datasets: "processes",
    q: `doc{${cpf}}`,
    returnupdates: options.returnupdates ?? true,
    updateslimit: options.updateslimit ?? 100,
  };

  log("Consultando Bigdatacorp API", { cpf: cpf.substring(0, 3) + "***" });

  await rateLimiter.acquire();

  try {
    const response = await axios.post<BigdatacorpProcessesResponse>(
      BIGDATACORP_API_URL,
      requestPayload,
      {
        headers: {
          AccessToken: CHAVE_TOKEN,
          TokenId: TOKEN_ID,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        timeout: 30000,
      }
    );

    const statusCode = response.data.Status?.processes?.[0]?.Code;
    const statusMessage = response.data.Status?.processes?.[0]?.Message;
    
    if (!response.data.Status || statusCode !== 0) {
      const errorMsg = statusMessage || JSON.stringify(response.data);
      log("Erro na API Bigdatacorp", { 
        code: statusCode, 
        message: errorMsg,
        fullResponse: response.data 
      });
      throw new Error(`Bigdatacorp retornou erro: ${errorMsg}`);
    }

    const processData = response.data.Result?.[0]?.Processes;
    if (!processData) {
      log("Resposta da API não contém dados de processos", { response: response.data });
      throw new Error("Resposta da API não contém dados de processos");
    }

    log("Consulta Bigdatacorp bem-sucedida", {
      totalProcessos: processData.TotalLawsuits,
      statusCode: statusCode,
    });

    return response.data;
  } catch (error) {
    if (error instanceof AxiosError) {
      log("Erro HTTP na API Bigdatacorp", {
        status: error.response?.status,
        statusText: error.response?.statusText,
        message: error.message,
        data: error.response?.data,
      });
      
      const errorDetail = error.response?.data?.Status?.Message 
        || error.response?.data?.message 
        || error.response?.statusText 
        || error.message;
      
      throw new Error(`Bigdatacorp API falhou (${error.response?.status || 'network error'}): ${errorDetail}`);
    }
    throw error;
  }
}

export async function consultarProcessosJudiciaisComRetry(
  cpf: string,
  maxRetries = 3
): Promise<BigdatacorpProcessesResponse> {
  let lastError: Error;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await consultarProcessosJudiciais(cpf);
    } catch (error) {
      lastError = error as Error;

      if (attempt < maxRetries) {
        const delayMs = Math.pow(2, attempt) * 1000;
        log(`Tentativa ${attempt} falhou, aguardando ${delayMs}ms antes de retry...`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  throw new Error(`Falha após ${maxRetries} tentativas: ${lastError!.message}`);
}

export function isBigdatacorpConfigured(): boolean {
  return !!CHAVE_TOKEN && !!TOKEN_ID;
}
