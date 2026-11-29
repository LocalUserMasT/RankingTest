import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import './styles.css';
import Top from './pages/Top';
import { SoloPlay, SoloSetup } from './pages/Solo';
import { FriendsEntry, Lobby, Match, RoomInvite } from './pages/Friends';
import Result from './pages/Result';
import Admin from './pages/Admin';
import { About, NotFound } from './pages/Misc';
import { Login, Profile } from './pages/Account';
import { Ranked, Ranking } from './pages/Ranked';
import { Create } from './pages/Create';
import { Challenge, MyQuestions } from './pages/MyQuestions';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Top />} />
        <Route path="/solo" element={<SoloSetup />} />
        <Route path="/solo/play/:gameId" element={<SoloPlay />} />
        <Route path="/friends" element={<FriendsEntry />} />
        <Route path="/room/:inviteToken" element={<RoomInvite />} />
        <Route path="/lobby/:roomId" element={<Lobby />} />
        <Route path="/match/:matchId" element={<Match />} />
        <Route path="/result/:gameId" element={<Result />} />
        <Route path="/ranked" element={<Ranked />} />
        <Route path="/ranking" element={<Ranking />} />
        <Route path="/login" element={<Login />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/create" element={<Create />} />
        <Route path="/my/questions" element={<MyQuestions />} />
        <Route path="/challenge/:slug" element={<Challenge />} />
        <Route path="/about" element={<About />} />
        <Route path="/admin" element={<Admin />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
