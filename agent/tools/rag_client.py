"""
RAG 服务 HTTP 客户端

外部知识库契约（自有 RAG / mock_rag 均需实现）：
  GET  {base}/health
  POST {base}/api/v1/retrieve
       body: {"question": str, "top_k": int}
       resp: {"sources": [{"text","source","page","score"}], "max_score": float, ...}

原文依据的摘取和校验在 Agent 侧（knowledge_answer），不依赖 RAG 服务内的 LLM。
"""

import logging
import time
from collections import OrderedDict
from copy import deepcopy
from typing import Any, Optional

import httpx

from app.core.config import get_settings
from app.core.resilience import guarded_call

logger = logging.getLogger(__name__)


class RAGClient:
    """RAG 服务 HTTP 客户端：只拉检索片段。"""

    def __init__(
        self,
        base_url: str | None = None,
        timeout: float | None = None,
        api_key: str | None = None,
    ):
        settings = get_settings()
        self.base_url = (base_url or settings.RAG_SERVICE_URL).rstrip("/")
        self.timeout = timeout if timeout is not None else settings.RAG_TIMEOUT_SECONDS
        self.api_key = api_key if api_key is not None else settings.RAG_API_KEY
        self._client: Optional[httpx.AsyncClient] = None
        self._answers = OrderedDict()

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                timeout=self.timeout,
                limits=httpx.Limits(max_keepalive_connections=5, max_connections=10),
                trust_env=False,
            )
        return self._client

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["X-API-Key"] = self.api_key
        return headers

    async def retrieve(
        self, question: str, top_k: int = 10
    ) -> dict[str, Any]:
        """检索知识片段，返回 {sources, max_score, retrieve_mode}；失败时带 error。"""
        client = await self._get_client()
        # 保留长描述的开头和末尾，兼容旧版检索接口的 500 字符限制。
        query = question if len(question) <= 500 else question[:249] + "…" + question[-250:]
        payload = {"question": query, "top_k": top_k}

        async def call() -> httpx.Response:
            response = await client.post(
                f"{self.base_url}/api/v1/retrieve",
                json=payload,
                headers=self._headers(),
            )
            response.raise_for_status()
            return response

        try:
            # 决策：检索 HTTP 不重试（RAG 服务内的云端向量化/重排已各有一次重试），只做熔断。
            response = await guarded_call("rag", call, retries=0)
            data = response.json()
            sources = data.get("sources") or []
            if not sources and data.get("retrieve_mode") == "none":
                return {"sources": [], "max_score": 0.0, "error": "IndexUnavailable", "message": "知识库尚未就绪，请稍后重试"}
            return {
                "sources": sources,
                "max_score": float(data.get("max_score", 0.0) or 0.0),
                "index_version": data.get("index_version"),
                "retrieve_mode": data.get("retrieve_mode", ""),
            }
        except Exception as e:
            logger.warning("RAG retrieve failed: %s", type(e).__name__)
            return {
                "sources": [],
                "max_score": 0.0,
                "error": type(e).__name__,
                "message": "知识服务暂时不可用，请稍后重试",
            }

    async def query_knowledge(self, question: str, top_k: int = 10) -> dict:
        """检索片段并在本侧摘出原文依据，返回 {has_answer, source_quote, confidence, sources}。"""
        from agent.tools.knowledge_answer import answer_from_sources

        settings = get_settings()
        key = (question.strip(), top_k, settings.EXTRACT_MODEL_NAME or settings.GENERATE_MODEL_NAME)
        cached = self._answers.get(key)
        if cached and cached[0] > time.monotonic():
            version = cached[2]
            health = await self.health_check() if version else {}
            if not version or (health.get("status") == "healthy" and health.get("index_version") == version):
                if self._answers.get(key) is cached:
                    self._answers.move_to_end(key)
                return {**deepcopy(cached[1]), "cache_hit": True}
        self._answers.pop(key, None)

        retrieved = await self.retrieve(question, top_k=top_k)
        if retrieved.get("error"):
            return {
                "has_answer": False,
                "error": retrieved["error"],
                "message": retrieved.get("message", "知识服务暂时不可用，请稍后重试"),
                "confidence": 0.0,
                "sources": [],
            }

        sources = retrieved.get("sources") or []
        if not sources:
            return {
                "has_answer": False,
                "answer": "",
                "confidence": 0.0,
                "sources": [],
                "message": "知识库未找到相关内容",
            }

        result = await answer_from_sources(
            question,
            sources,
            max_score=float(retrieved.get("max_score", 0.0) or 0.0),
        )
        if result.get('has_answer'):
            self._answers[key] = (time.monotonic() + 300, deepcopy(result), retrieved.get("index_version"))
            while len(self._answers) > 128:
                self._answers.popitem(last=False)
        return result

    async def health_check(self) -> dict:
        """检查 RAG 服务健康状态"""
        client = await self._get_client()
        try:
            response = await client.get(
                f"{self.base_url}/health",
                timeout=2.0,
                headers=self._headers(),
            )
            if response.status_code == 200:
                data = response.json()
                status = "degraded" if data.get("index_ready") is False else data.get("status", "healthy")
                return {**data, "status": status}
            return {"status": "degraded"}
        except Exception:
            return {"status": "down"}

    async def close(self):
        if self._client:
            await self._client.aclose()
            self._client = None
