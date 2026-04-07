import os
import io
import json
import zipfile
import requests
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List, Dict, Any, Optional
from dotenv import load_dotenv

# LangChain imports
from langchain_google_genai import ChatGoogleGenerativeAI
from langchain_core.messages import HumanMessage, SystemMessage, AIMessage

load_dotenv()

app = FastAPI()

# Configure CORS for local React development
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
# In-memory cache for repository contents
repo_contents_cache = {}

class ChatMessage(BaseModel):
    role: str
    content: str
    
class ChatRequest(BaseModel):
    messages: List[ChatMessage]
    context: str
    repo_full_name: Optional[str] = None
    token: Optional[str] = None
    gemini_key: Optional[str] = None

class InsightsRequest(BaseModel):
    repo_full_name: str
    token: Optional[str] = None
    gemini_key: Optional[str] = None
    context: str


def fetch_repo_contents(repo_full_name, token):
    if repo_full_name in repo_contents_cache:
        return repo_contents_cache[repo_full_name]
        
    url = f"https://api.github.com/repos/{repo_full_name}/zipball"
    headers = {"Authorization": f"token {token}"} if token else {}
    
    response = requests.get(url, headers=headers)
    if response.status_code != 200:
        return f"Warning: Could not fetch repo content ({response.status_code})"
        
    code_summary = []
    MAX_FILE_SIZE = 50000 # 50KB limit per file to avoid context bloating
    
    with zipfile.ZipFile(io.BytesIO(response.content)) as z:
        for fileinfo in z.infolist():
            if fileinfo.is_dir(): continue
            
            # Skip binary files and large files
            if any(fileinfo.filename.endswith(ext) for ext in [".png", ".jpg", ".jpeg", ".gif", ".ico", ".pdf", ".zip", ".exe"]):
                continue
            
            if fileinfo.file_size > MAX_FILE_SIZE:
                 continue
                 
            try:
                with z.open(fileinfo) as f:
                    content = f.read().decode('utf-8')
                    # Remove the first folder from the path (GitHub adds one)
                    name_parts = fileinfo.filename.split('/')
                    clean_name = "/".join(name_parts[1:])
                    code_summary.append(f"--- File: {clean_name} ---\n{content}\n")
            except:
                continue
                
    full_text = "\n".join(code_summary)
    # Cache it for performance (simple in-memory cache)
    repo_contents_cache[repo_full_name] = full_text
    return full_text

# Initialize Gemini Model via LangChain
# Will automatically pick up GOOGLE_API_KEY from environment
try:
    llm = ChatGoogleGenerativeAI(
        model="gemini-2.0-flash",
        api_key="AIzaSyBaQh01eppmwlXkIOsKSo01c1axY1Jmcww",
    )
except Exception as e:
    print(f"Failed to initialize Langchain LLM: {e}")
    llm = None


@app.post("/api/chat")
async def chat_endpoint(req: ChatRequest):
    # Use user-provided key or fallback to env
    api_key = req.gemini_key or os.getenv("GOOGLE_API_KEY")
    
    if not api_key:
         raise HTTPException(status_code=400, detail="Gemini API Key is required. Please provide it in the login screen.")
         
    try:
        # Initialize LLM with the specific key for this request
        dynamic_llm = ChatGoogleGenerativeAI(model="gemini-2.5-flash", google_api_key=api_key)
        
        # Determine if we should fetch repo contents for deep knowledge
        repo_code = ""
        if req.repo_full_name:
            repo_code = fetch_repo_contents(req.repo_full_name, req.token)
            
        # Build Langchain message history
        system_prompt = (
            "You are GitMind AI, a codebase intelligence assistant. "
            "Help developers understand the project structure, logic, and patterns. "
            "Be concise and technical.\n\n"
            f"Repo Summary Statistics:\n{req.context}\n\n"
        )
        
        if repo_code:
            system_prompt += f"FULL REPOSITORY SOURCE CODE:\n{repo_code}\n"
        
        langchain_messages = [SystemMessage(content=system_prompt)]
        
        # 2. Append the conversation history
        for msg in req.messages:
            if msg.role == "user":
                langchain_messages.append(HumanMessage(content=msg.content))
            elif msg.role == "assistant":
                langchain_messages.append(AIMessage(content=msg.content))
                
        # 3. Invoke the LangChain Google GenAI Model
        response = dynamic_llm.invoke(langchain_messages)
        return {"content": response.content}
        
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/insights")
async def insights_endpoint(req: InsightsRequest):
    api_key = req.gemini_key or os.getenv("GOOGLE_API_KEY")
    if not api_key:
        raise HTTPException(status_code=400, detail="Gemini API Key required for insights.")
    
    try:
        dynamic_llm = ChatGoogleGenerativeAI(model="gemini-2.0-flash", google_api_key=api_key)
        
        prompt = (
            "You are a Lead Architect. Provide technical onboarding insights for this repository. "
            "Identify: 1. Core Logic 'Hotspots' (crucial files), 2. Architectural Pattern (e.g., MVC, Layered), 3. Entry Point. "
            f"Repository: {req.repo_full_name}\n"
            f"Context: {req.context}\n"
            "Format your response as a JSON object with keys: 'hotspots' (list of strings), 'architecture' (string), 'entry_point' (string), 'summary' (string)."
        )
        
        response = dynamic_llm.invoke([SystemMessage(content="Output ONLY valid JSON."), HumanMessage(content=prompt)])
        content = response.content.strip().replace("```json", "").replace("```", "")
        return json.loads(content)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
