@ui @mud @mud-ai
Feature: MUD dashboard
  As a game master
  I want to create games and step them turn by turn
  So that I can review each turn and its rendered card

  Scenario: Create a game, play a turn and see the opening card
    Given I am on the MUD dashboard
    When I create a MUD game with theme "terminal"
    Then the MUD game should have 1 turn
    When I play the next MUD turn
    Then the MUD game should have 2 turns
    When I open MUD turn 1
    Then the MUD turn 1 card should load

  Scenario: The mud-demo walkthrough completes
    Given a walkthrough session for scenario "mud-demo"
    When I open the walkthrough stream view
    Then the walkthrough session should complete within 300 seconds
