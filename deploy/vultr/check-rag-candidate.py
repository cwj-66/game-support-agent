import asyncio, json, sys, time
sys.path.insert(0,'/tmp/rag-evidence-candidate')
from agent.tools.rag_client import RAGClient
from app.core.config import get_settings
async def main():
    s=get_settings()
    print(json.dumps({'reasoning_model':s.REASONING_MODEL_NAME,'generate_model':s.GENERATE_MODEL_NAME}),flush=True)
    client=RAGClient()
    try:
        for question in ['「黑珍珠」宣传海报怎么获得？','「黑珍珠」宣传海报怎么获得？','黑珍珠宣传海报在商城的购买价格是多少？']:
            start=time.perf_counter()
            result=await client.query_knowledge(question)
            print(json.dumps({'question':question,'seconds':round(time.perf_counter()-start,2),**result},ensure_ascii=False),flush=True)
    finally:await client.close()
asyncio.run(main())
